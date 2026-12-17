
    (() => {
      const PDFJS_ASSET = "./vendor/pdf.min.js";
      const WORKER_ASSET = "./vendor/pdf.worker.min.js";
      const PDFLIB_ASSET = "./vendor/pdf-lib.min.js";
      const IGNORED_FILES = new Set(["thumbs.db", ".ds_store", "desktop.ini"]);

      const el = {
        engineBadge: document.getElementById("engineBadge"),
        packagerBox: document.getElementById("packagerBox"),
        btnPackageCdn: document.getElementById("btnPackageCdn"),
        packageStatus: document.getElementById("packageStatus"),
        dirStatusBadge: document.getElementById("dirStatusBadge"),
        dirNameText: document.getElementById("dirNameText"),
        btnPickDir: document.getElementById("btnPickDir"),
        btnClearDir: document.getElementById("btnClearDir"),
        skipExistingLabel: document.getElementById("skipExistingLabel"),
        skipExistingCheck: document.getElementById("skipExistingCheck"),
        copyExcludedLabel: document.getElementById("copyExcludedLabel"),
        copyExcludedCheck: document.getElementById("copyExcludedCheck"),
        copyNonPdfLabel: document.getElementById("copyNonPdfLabel"),
        copyNonPdfCheck: document.getElementById("copyNonPdfCheck"),
        saveCsvCheck: document.getElementById("saveCsvCheck"),
        logBox: document.getElementById("logBox"),
        // Compress tab
        dropzone: document.getElementById("dropzone"),
        btnPickFiles: document.getElementById("btnPickFiles"),
        btnPickFolder: document.getElementById("btnPickFolder"),
        fileInput: document.getElementById("fileInput"),
        folderInput: document.getElementById("folderInput"),
        queueWrap: document.getElementById("queueWrap"),
        queueSummaryText: document.getElementById("queueSummaryText"),
        queueTbody: document.getElementById("queueTbody"),
        btnSelectTargets: document.getElementById("btnSelectTargets"),
        btnSelectAll: document.getElementById("btnSelectAll"),
        btnClearQueue: document.getElementById("btnClearQueue"),
        dpiSelect: document.getElementById("dpiSelect"),
        colorSelect: document.getElementById("colorSelect"),
        qualityBox: document.getElementById("qualityBox"),
        qualityRange: document.getElementById("qualityRange"),
        qualityVal: document.getElementById("qualityVal"),
        thresholdBox: document.getElementById("thresholdBox"),
        thresholdRange: document.getElementById("thresholdRange"),
        thresholdVal: document.getElementById("thresholdVal"),
        workerSelect: document.getElementById("workerSelect"),
        workerHint: document.getElementById("workerHint"),
        skipThreshold: document.getElementById("skipThreshold"),
        splitSize: document.getElementById("splitSize"),
        autoMergeCheck: document.getElementById("autoMergeCheck"),
        pageRange: document.getElementById("pageRange"),
        previewCard: document.getElementById("previewCard"),
        previewFileName: document.getElementById("previewFileName"),
        previewZoomCheck: document.getElementById("previewZoomCheck"),
        previewPageNum: document.getElementById("previewPageNum"),
        btnRefreshPreview: document.getElementById("btnRefreshPreview"),
        previewCanvas: document.getElementById("previewCanvas"),
        previewStatus: document.getElementById("previewStatus"),
        previewSizeInfo: document.getElementById("previewSizeInfo"),
        btnStart: document.getElementById("btnStart"),
        btnStop: document.getElementById("btnStop"),
        progressWrap: document.getElementById("progressWrap"),
        progressBar: document.getElementById("progressBar"),
        statusText: document.getElementById("statusText"),
        sizeEstimate: document.getElementById("sizeEstimate"),
        // Merge tab
        mergeDropzone: document.getElementById("mergeDropzone"),
        mergeFileInput: document.getElementById("mergeFileInput"),
        mergeList: document.getElementById("mergeList"),
        mergedFileName: document.getElementById("mergedFileName"),
        btnMergeStart: document.getElementById("btnMergeStart"),
        btnMergeSort: document.getElementById("btnMergeSort"),
        btnMergeClear: document.getElementById("btnMergeClear"),
        mergeProgressWrap: document.getElementById("mergeProgressWrap"),
        mergeProgressBar: document.getElementById("mergeProgressBar"),
        mergeStatusText: document.getElementById("mergeStatusText"),
        mergeSizeText: document.getElementById("mergeSizeText")
      };

      const supportsParallelWorker =
        typeof Worker !== "undefined" &&
        typeof OffscreenCanvas !== "undefined" &&
        typeof createImageBitmap === "function";

      if (!supportsParallelWorker) {
        el.workerSelect.value = "1";
        el.workerSelect.disabled = true;
        el.workerHint.textContent = "이 브라우저는 OffscreenCanvas 미지원 (단일 스레드 모드)";
      } else {
        const cores = navigator.hardwareConcurrency || 4;
        const defaultW = cores >= 4 ? "4" : "2";
        el.workerSelect.value = defaultW;
        el.workerHint.textContent = `감지된 CPU 코어: ${cores}개 (OffscreenCanvas 병렬 활성)`;
      }

      let engineReady = false;
      let outputDirHandle = null;
      let fileQueue = [];
      let nonPdfQueue = [];
      let nextQueueId = 1;
      let isScanning = false;
      let isRunning = false;
      let cancelRequested = false;
      let mergeFiles = [];

      let previewTargetItem = null;
      let previewCache = { file: null, pageNum: 0, dpi: 0, width: 0, height: 0, rgba: null };
      let previewTimer = null;
      let previewRenderSeq = 0;
      const previewOffscreen = document.createElement("canvas");

      // --- 병렬 인코딩용 인라인 Web Worker 풀 ---
      const ENCODER_WORKER_CODE = `
        function packRgbaTo1Bit(rgba, width, height, threshold) {
          const rowBytes = Math.ceil(width / 8);
          const packed = new Uint8Array(rowBytes * height);
          for (let y = 0; y < height; y++) {
            const rowOff = y * rowBytes;
            const pxRowOff = y * width * 4;
            for (let x = 0; x < width; x++) {
              const p = pxRowOff + x * 4;
              const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
              if (lum >= threshold) packed[rowOff + (x >> 3)] |= (0x80 >> (x & 7));
            }
          }
          return packed;
        }

        async function zlibCompress(uint8Array) {
          const cs = new CompressionStream("deflate");
          const writer = cs.writable.getWriter();
          writer.write(uint8Array);
          writer.close();
          const outBuf = await new Response(cs.readable).arrayBuffer();
          return new Uint8Array(outBuf);
        }

        let workCanvas = null;

        self.onmessage = async (e) => {
          const { jobId, bitmap, width, height, colorMode, quality, bwThreshold } = e.data;
          try {
            if (!workCanvas) workCanvas = new OffscreenCanvas(width, height);
            workCanvas.width = width;
            workCanvas.height = height;
            const ctx = workCanvas.getContext("2d", { willReadFrequently: colorMode !== "color" });
            ctx.drawImage(bitmap, 0, 0);
            bitmap.close();

            if (colorMode === "bw_flate") {
              const rgba = ctx.getImageData(0, 0, width, height).data;
              const packed = packRgbaTo1Bit(rgba, width, height, bwThreshold);
              const compressed = await zlibCompress(packed);
              self.postMessage({ jobId, ok: true, buffer: compressed.buffer }, [compressed.buffer]);
            } else {
              if (colorMode === "gray") {
                const imgData = ctx.getImageData(0, 0, width, height);
                const d = imgData.data;
                for (let i = 0; i < d.length; i += 4) {
                  const g = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
                  d[i] = d[i + 1] = d[i + 2] = g;
                }
                ctx.putImageData(imgData, 0, 0);
              }
              const blob = await workCanvas.convertToBlob({ type: "image/jpeg", quality });
              const buf = await blob.arrayBuffer();
              self.postMessage({ jobId, ok: true, buffer: buf }, [buf]);
            }
          } catch (err) {
            try { bitmap.close(); } catch (_) {}
            self.postMessage({ jobId, ok: false, error: err.message || String(err) });
          }
        };
      `;

      class EncoderWorkerPool {
        constructor(size) {
          this.size = size;
          this.blobUrl = URL.createObjectURL(new Blob([ENCODER_WORKER_CODE], { type: "application/javascript" }));
          this.workers = [];
          this.idle = [];
          this.queue = [];
          this.pending = new Map();
          this.nextJobId = 1;

          for (let i = 0; i < size; i++) {
            const w = new Worker(this.blobUrl);
            w.onmessage = (e) => {
              const { jobId, ok, buffer, error } = e.data;
              const entry = this.pending.get(jobId);
              this.pending.delete(jobId);
              this.idle.push(w);
              this._dispatch();
              if (entry) {
                if (ok) entry.resolve(new Uint8Array(buffer));
                else entry.reject(new Error(error));
              }
            };
            w.onerror = () => {
              this.idle.push(w);
              this._dispatch();
            };
            this.workers.push(w);
            this.idle.push(w);
          }
        }
        encode(bitmap, width, height, colorMode, quality, bwThreshold) {
          return new Promise((resolve, reject) => {
            const jobId = this.nextJobId++;
            this.pending.set(jobId, { resolve, reject });
            this.queue.push({ jobId, bitmap, width, height, colorMode, quality, bwThreshold });
            this._dispatch();
          });
        }
        _dispatch() {
          while (this.idle.length > 0 && this.queue.length > 0) {
            const w = this.idle.pop();
            const job = this.queue.shift();
            w.postMessage(job, [job.bitmap]);
          }
        }
        terminate() {
          this.workers.forEach(w => w.terminate());
          this.workers = [];
          this.idle = [];
          this.queue.forEach(j => { try { j.bitmap.close(); } catch (_) {} });
          this.queue = [];
          this.pending.clear();
          URL.revokeObjectURL(this.blobUrl);
        }
      }

      document.querySelectorAll(".tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
          document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
          btn.classList.add("active");
          document.getElementById("panel-" + btn.dataset.tab).classList.add("active");
        });
      });

      function log(msg) {
        const now = new Date().toTimeString().slice(0, 8);
        el.logBox.textContent += `\n[${now}] ${msg}`;
        el.logBox.scrollTop = el.logBox.scrollHeight;
      }

      function formatBytes(bytes) {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
        return (bytes / 1048576).toFixed(2) + " MB";
      }

      function getTimestampTag() {
        const d = new Date();
        const pad = n => String(n).padStart(2, "0");
        return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      }

      function csvEscape(val) {
        const s = String(val ?? "");
        if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
        return s;
      }

      function buildCsvReportBlob(pdfItems, otherItems) {
        const header = ["상대경로", "파일명", "구분", "페이지수", "원본크기(MB)", "결과크기(MB)", "절감률(%)", "처리결과", "비고"];
        const lines = [header.map(csvEscape).join(",")];

        for (const item of pdfItems) {
          const origMB = (item.file.size / 1048576).toFixed(2);
          let outMB = "-";
          let ratio = "-";
          let resultLabel = "변환 제외";
          let note = item.reportNote || item.reason || "";

          if (item.runState === "done") {
            resultLabel = "압축 완료";
            if (typeof item.resultBytes === "number") {
              outMB = (item.resultBytes / 1048576).toFixed(2);
              ratio = ((1 - item.resultBytes / item.file.size) * 100).toFixed(1);
            }
          } else if (item.runState === "copied") {
            resultLabel = "원본 복사됨";
            outMB = origMB;
            ratio = "0.0";
          } else if (item.runState === "skipped_exists") {
            resultLabel = "이미 존재 (건너뜀)";
            if (typeof item.resultBytes === "number") {
              outMB = (item.resultBytes / 1048576).toFixed(2);
              ratio = ((1 - item.resultBytes / item.file.size) * 100).toFixed(1);
            }
          } else if (item.runState === "skipped_size") {
            resultLabel = "절감 미미 (저장 생략)";
            if (typeof item.resultBytes === "number") {
              outMB = (item.resultBytes / 1048576).toFixed(2);
              ratio = ((1 - item.resultBytes / item.file.size) * 100).toFixed(1);
            }
          } else if (item.status === "error") {
            resultLabel = "오류";
          } else if (item.selected) {
            resultLabel = "미처리 (중단됨)";
          }

          lines.push([
            item.relPath, item.file.name, "PDF", item.numPages || "",
            origMB, outMB, ratio, resultLabel, note
          ].map(csvEscape).join(","));
        }

        for (const item of otherItems) {
          const origMB = (item.file.size / 1048576).toFixed(2);
          let resultLabel = item.reportNote || "복사 안 함";
          let outMB = "-";
          let ratio = "-";
          if (item.runState === "copied") {
            resultLabel = "일반 파일 복사됨";
            outMB = origMB;
            ratio = "0.0";
          } else if (item.runState === "skipped_exists") {
            resultLabel = "이미 존재 (건너뜀)";
            outMB = origMB;
            ratio = "0.0";
          }
          lines.push([
            item.relPath, item.file.name, "일반파일", "-",
            origMB, outMB, ratio, resultLabel, item.reportNote || ""
          ].map(csvEscape).join(","));
        }

        return new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      }

      function triggerDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }

      // 출력 폴더 내 동일 이름 파일 존재 여부 확인 (0바이트 손상 파일은 미존재로 간주)
      async function checkFileExistsInFolder(filename, relDir = []) {
        if (!outputDirHandle) return { exists: false, size: 0 };
        try {
          let targetDir = outputDirHandle;
          for (const seg of relDir) {
            if (!seg) continue;
            targetDir = await targetDir.getDirectoryHandle(seg, { create: false });
          }
          const fh = await targetDir.getFileHandle(filename, { create: false });
          const f = await fh.getFile();
          if (f.size > 0) return { exists: true, size: f.size };
          return { exists: false, size: 0 };
        } catch (_) {
          return { exists: false, size: 0 };
        }
      }

      async function writeBlobToFolderOnly(blob, filename, relDir = []) {
        if (!outputDirHandle) return false;
        let perm = await outputDirHandle.queryPermission({ mode: "readwrite" });
        if (perm !== "granted") {
          perm = await outputDirHandle.requestPermission({ mode: "readwrite" });
        }
        if (perm !== "granted") return false;

        let targetDir = outputDirHandle;
        for (const seg of relDir) {
          if (!seg) continue;
          targetDir = await targetDir.getDirectoryHandle(seg, { create: true });
        }
        const fileHandle = await targetDir.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        return true;
      }

      async function saveOutputBlob(blob, filename, relDir = []) {
        if (outputDirHandle) {
          try {
            const ok = await writeBlobToFolderOnly(blob, filename, relDir);
            if (ok) return "folder";
          } catch (err) {
            log(`[폴더 저장 실패 → 다운로드 전환] ${filename}: ${err.message}`);
          }
        }
        const flatName = relDir.length ? `${relDir.join("__")}__${filename}` : filename;
        triggerDownload(blob, flatName);
        return "download";
      }

      function updateDirUI() {
        if (outputDirHandle) {
          el.dirStatusBadge.textContent = "자동 저장 활성";
          el.dirStatusBadge.className = "badge badge-ok";
          el.dirNameText.textContent = `선택된 폴더: "${outputDirHandle.name}"`;
          el.btnClearDir.style.display = "inline-block";
          el.skipExistingCheck.disabled = false;
          el.skipExistingCheck.checked = true;
          el.skipExistingLabel.classList.remove("disabled");
          el.copyExcludedCheck.disabled = false;
          el.copyExcludedLabel.classList.remove("disabled");
          el.copyNonPdfCheck.disabled = false;
          el.copyNonPdfLabel.classList.remove("disabled");
        } else {
          el.dirStatusBadge.textContent = "미지정 (브라우저 기본 다운로드)";
          el.dirStatusBadge.className = "badge badge-warn";
          el.dirNameText.textContent = "";
          el.btnClearDir.style.display = "none";
          el.skipExistingCheck.checked = false;
          el.skipExistingCheck.disabled = true;
          el.skipExistingLabel.classList.add("disabled");
          el.copyExcludedCheck.checked = false;
          el.copyExcludedCheck.disabled = true;
          el.copyExcludedLabel.classList.add("disabled");
          el.copyNonPdfCheck.checked = false;
          el.copyNonPdfCheck.disabled = true;
          el.copyNonPdfLabel.classList.add("disabled");
        }
        renderQueueTable();
      }

      el.btnPickDir.addEventListener("click", async () => {
        if (typeof window.showDirectoryPicker !== "function") {
          alert("현재 브라우저는 File System Access API를 지원하지 않습니다. 기본 다운로드 방식으로 이용하세요.");
          return;
        }
        try {
          outputDirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
          updateDirUI();
          log(`출력 폴더 지정 완료: "${outputDirHandle.name}" (하위 폴더 구조 유지 및 이어하기 활성)`);
        } catch (err) {
          if (err.name !== "AbortError") {
            log(`출력 폴더 지정 불가 (${err.name}): ${err.message} — 기본 다운로드로 동작합니다.`);
            alert("출력 폴더를 열 수 없습니다. (브라우저 보안 정책으로 file:// 환경에서 차단된 경우 기본 다운로드를 사용해 주세요.)");
          }
        }
      });

      el.btnClearDir.addEventListener("click", () => {
        outputDirHandle = null;
        updateDirUI();
        log("출력 폴더 지정을 해제했습니다. (브라우저 기본 다운로드 사용)");
      });

      el.copyExcludedCheck.addEventListener("change", renderQueueTable);
      el.copyNonPdfCheck.addEventListener("change", renderQueueTable);

      function isIgnoredSystemFile(name) {
        return IGNORED_FILES.has(name.toLowerCase());
      }

      function readAllDirectoryEntries(dirReader) {
        return new Promise((resolve, reject) => {
          const all = [];
          function readBatch() {
            dirReader.readEntries(entries => {
              if (!entries.length) resolve(all);
              else { all.push(...entries); readBatch(); }
            }, reject);
          }
          readBatch();
        });
      }

      async function collectFromEntry(entry, dirSegments, outList) {
        if (entry.isFile) {
          if (isIgnoredSystemFile(entry.name)) return;
          const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
          outList.push({ file, relDir: [...dirSegments], isPdf: entry.name.toLowerCase().endsWith(".pdf") });
        } else if (entry.isDirectory) {
          const nextSegs = [...dirSegments, entry.name];
          const entries = await readAllDirectoryEntries(entry.createReader());
          for (const child of entries) await collectFromEntry(child, nextSegs, outList);
        }
      }

      async function extractDroppedEntries(dataTransfer) {
        const items = dataTransfer.items;
        if (items && items.length && typeof items[0].webkitGetAsEntry === "function") {
          const entries = [];
          for (let i = 0; i < items.length; i++) {
            const entry = items[i].webkitGetAsEntry();
            if (entry) entries.push(entry);
          }
          const collected = [];
          for (const entry of entries) await collectFromEntry(entry, [], collected);
          return collected;
        }
        return Array.from(dataTransfer.files)
          .filter(f => !isIgnoredSystemFile(f.name))
          .map(file => ({ file, relDir: [], isPdf: file.name.toLowerCase().endsWith(".pdf") }));
      }

      function extractInputFiles(fileList) {
        const out = [];
        for (const file of Array.from(fileList)) {
          if (isIgnoredSystemFile(file.name)) continue;
          let relDir = [];
          if (file.webkitRelativePath) {
            const parts = file.webkitRelativePath.split("/").filter(Boolean);
            parts.pop();
            relDir = parts;
          }
          out.push({ file, relDir, isPdf: file.name.toLowerCase().endsWith(".pdf") });
        }
        return out;
      }

      function base64ToBlobUrl(b64, mime) {
        const bin = atob(b64.trim());
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: mime }));
      }

      function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        const chunkSize = 0x8000;
        let binary = "";
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
      }

      function loadScript(src) {
        return new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = src;
          s.dataset.runtime = "true";
          s.onload = resolve;
          s.onerror = () => reject(new Error("스크립트 로드 실패: " + src));
          document.head.appendChild(s);
        });
      }

      async function initEngine() {
        const embPdf = document.getElementById("embedded-pdfjs").textContent.trim();
        const embWorker = document.getElementById("embedded-worker").textContent.trim();
        const embPdfLib = document.getElementById("embedded-pdflib").textContent.trim();

        if (embPdf && embWorker && embPdfLib) {
          try {
            const pdfUrl = base64ToBlobUrl(embPdf, "application/javascript");
            const workerUrl = base64ToBlobUrl(embWorker, "application/javascript");
            const pdfLibUrl = base64ToBlobUrl(embPdfLib, "application/javascript");
            await Promise.all([loadScript(pdfUrl), loadScript(pdfLibUrl)]);
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
            engineReady = true;
            el.engineBadge.textContent = "오프라인 엔진 내장됨 (인터넷 불필요)";
            el.engineBadge.className = "badge badge-ok";
            el.packagerBox.style.display = "none";
            el.logBox.textContent = "[준비 완료] 오프라인 엔진이 로드되었습니다. 병렬 워커로 고속 압축할 수 있습니다.";
            return;
          } catch (err) {
            el.engineBadge.textContent = "내장 엔진 로드 실패";
            log("내장 엔진 로드 오류: " + err.message);
            return;
          }
        }

        if (location.protocol === "file:") {
          el.engineBadge.textContent = "배포본 HTML을 열어 주세요";
          el.logBox.textContent = "개발 소스는 로컬 HTTP 서버에서 열고, file://에서는 배포본 pdf_tool.html을 사용하세요.";
          return;
        }
        el.packagerBox.style.display = "block";
        try {
          await Promise.all([loadScript(PDFJS_ASSET), loadScript(PDFLIB_ASSET)]);
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(WORKER_ASSET, document.baseURI).href;
          engineReady = true;
          el.engineBadge.textContent = "개발 모드 (로컬 엔진)";
          el.engineBadge.className = "badge badge-warn";
          el.logBox.textContent = "[안내] 현재 개발 모드입니다. 상단 버튼으로 오프라인 단일 HTML을 생성해 폐쇄망으로 반입하세요.";
        } catch (err) {
          el.engineBadge.textContent = "로컬 엔진 없음";
          el.engineBadge.className = "badge badge-warn";
          el.logBox.textContent = "[오류] 로컬 vendor 파일을 로드하지 못했습니다.";
        }
      }

      el.btnPackageCdn.addEventListener("click", async () => {
        el.btnPackageCdn.disabled = true;
        el.packageStatus.textContent = "로컬 PDF 엔진 및 소스 읽는 중...";
        try {
          const [pdfRes, workerRes, libRes, cssRes, jsRes, pdfNotice, libNotice] = await Promise.all(
            [PDFJS_ASSET, WORKER_ASSET, PDFLIB_ASSET, "./styles.css", "./app.js", "./vendor/LICENSE.pdfjs", "./vendor/LICENSE.pdf-lib"].map(path => fetch(path))
          );
          if (![pdfRes, workerRes, libRes, cssRes, jsRes, pdfNotice, libNotice].every(res => res.ok)) throw new Error("로컬 파일 읽기 실패");
          const [pdfBuf, workerBuf, libBuf] = await Promise.all([
            pdfRes.arrayBuffer(), workerRes.arrayBuffer(), libRes.arrayBuffer()
          ]);

          el.packageStatus.textContent = "단일 HTML 조립 중...";
          const clone = document.documentElement.cloneNode(true);
          clone.querySelectorAll('[data-runtime="true"]').forEach(n => n.remove());
          clone.querySelector("#embedded-pdfjs").textContent = arrayBufferToBase64(pdfBuf);
          clone.querySelector("#embedded-worker").textContent = arrayBufferToBase64(workerBuf);
          clone.querySelector("#embedded-pdflib").textContent = arrayBufferToBase64(libBuf);

          const css = document.createElement("style");
          css.id = "app-styles";
          css.textContent = await cssRes.text();
          clone.querySelector("#app-styles").replaceWith(css);
          const js = document.createElement("script");
          js.id = "app-script";
          js.textContent = await jsRes.text();
          if (/<\/style/i.test(css.textContent) || /<\/script/i.test(js.textContent)) {
            throw new Error("인라인 HTML 종료 태그가 포함된 소스");
          }
          clone.querySelector("#app-script").replaceWith(js);
          const policy = document.createElement("meta");
          policy.httpEquiv = "Content-Security-Policy";
          policy.content = "connect-src 'none'";
          clone.querySelector("meta[charset]").after(policy);
          const notices = "THIRD-PARTY NOTICES\nPDF.js 3.11.174\n" + await pdfNotice.text() +
            "\nPDF-Lib 1.17.1\n" + await libNotice.text();
          clone.querySelector("head").appendChild(document.createComment(notices.replaceAll("--", "- -")));

          clone.querySelector("#packagerBox").style.display = "none";
          clone.querySelector("#dirStatusBadge").textContent = "미지정 (브라우저 기본 다운로드)";
          clone.querySelector("#dirStatusBadge").className = "badge badge-warn";
          clone.querySelector("#dirNameText").textContent = "";
          clone.querySelector("#btnClearDir").style.display = "none";
          clone.querySelector("#skipExistingCheck").checked = false;
          clone.querySelector("#skipExistingCheck").disabled = true;
          clone.querySelector("#skipExistingLabel").className = "dir-option disabled";
          clone.querySelector("#copyExcludedCheck").checked = false;
          clone.querySelector("#copyExcludedCheck").disabled = true;
          clone.querySelector("#copyExcludedLabel").className = "dir-option disabled";
          clone.querySelector("#copyNonPdfCheck").checked = false;
          clone.querySelector("#copyNonPdfCheck").disabled = true;
          clone.querySelector("#copyNonPdfLabel").className = "dir-option disabled";
          clone.querySelector("#saveCsvCheck").checked = true;
          clone.querySelector("#queueWrap").style.display = "none";
          clone.querySelector("#queueTbody").innerHTML = "";
          clone.querySelector("#previewCard").style.display = "none";
          clone.querySelector("#progressWrap").style.display = "none";
          clone.querySelector("#mergeList").style.display = "none";
          clone.querySelector("#mergeList").innerHTML = "";
          clone.querySelector("#mergeProgressWrap").style.display = "none";
          clone.querySelector("#logBox").textContent = "준비 중...";
          clone.querySelector("#btnStart").disabled = true;
          clone.querySelector("#btnStop").disabled = true;
          clone.querySelector("#btnMergeStart").disabled = true;
          clone.querySelector("#btnMergeSort").disabled = true;
          clone.querySelector("#btnMergeClear").disabled = true;

          const blob = new Blob(["<!DOCTYPE html>\n" + clone.outerHTML], { type: "text/html;charset=utf-8" });
          triggerDownload(blob, "PDF_병렬압축병합기_오프라인완성본.html");
          el.packageStatus.textContent = "완료! 다운로드된 HTML을 폐쇄망 PC로 옮겨 사용하세요.";
          log("오프라인 완성본 HTML 생성 완료 (" + formatBytes(blob.size) + ")");
        } catch (err) {
          el.packageStatus.textContent = "실패: " + err.message;
          log("패키징 실패: " + err.message);
        } finally {
          el.btnPackageCdn.disabled = false;
        }
      });

      async function zlibCompress(uint8Array) {
        if (typeof CompressionStream === "undefined") {
          throw new Error("이 브라우저는 CompressionStream(1-bit Flate)을 지원하지 않습니다.");
        }
        const cs = new CompressionStream("deflate");
        const writer = cs.writable.getWriter();
        writer.write(uint8Array);
        writer.close();
        const outBuf = await new Response(cs.readable).arrayBuffer();
        return new Uint8Array(outBuf);
      }

      async function mergePartBlobs(partBlobs, onProgress) {
        const mergedPdf = await window.PDFLib.PDFDocument.create();
        for (let i = 0; i < partBlobs.length; i++) {
          if (onProgress) onProgress(i + 1, partBlobs.length);
          const buf = await partBlobs[i].arrayBuffer();
          const srcPdf = await window.PDFLib.PDFDocument.load(buf, { ignoreEncryption: true });
          const copied = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
          copied.forEach(p => mergedPdf.addPage(p));
          partBlobs[i] = null;
          await new Promise(r => setTimeout(r, 0));
        }
        const mergedBytes = await mergedPdf.save();
        return new Blob([mergedBytes], { type: "application/pdf" });
      }

      class SimplePdfWriter {
        constructor() {
          this.encoder = new TextEncoder();
          this.parts = [];
          this.offset = 0;
          this.offsets = {};
          this.pageIds = [];
          this.nextId = 3;

          this._pushStr("%PDF-1.4\n");
          this._pushBytes(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));
          this.offsets[1] = this.offset;
          this._pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        }
        _pushStr(str) {
          const bytes = this.encoder.encode(str);
          this.parts.push(bytes);
          this.offset += bytes.length;
        }
        _pushBytes(bytes) {
          this.parts.push(bytes);
          this.offset += bytes.length;
        }
        _appendPageObjects(imgDictHeader, imgBytes, ptW, ptH) {
          const imgId = this.nextId++;
          const contentId = this.nextId++;
          const pageId = this.nextId++;
          this.pageIds.push(pageId);

          this.offsets[imgId] = this.offset;
          this._pushStr(`${imgId} 0 obj\n${imgDictHeader}\nstream\n`);
          this._pushBytes(imgBytes);
          this._pushStr("\nendstream\nendobj\n");

          const streamStr = `q ${ptW.toFixed(2)} 0 0 ${ptH.toFixed(2)} 0 0 cm /Im0 Do Q`;
          this.offsets[contentId] = this.offset;
          this._pushStr(`${contentId} 0 obj\n<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream\nendobj\n`);

          this.offsets[pageId] = this.offset;
          this._pushStr(
            `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW.toFixed(2)} ${ptH.toFixed(2)}] ` +
            `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
          );
        }
        addJpegPage(jpegBytes, pxW, pxH, ptW, ptH) {
          const header =
            `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>`;
          this._appendPageObjects(header, jpegBytes, ptW, ptH);
        }
        addFlate1BitPage(compressedBytes, pxW, pxH, ptW, ptH) {
          const header =
            `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} ` +
            `/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode /Length ${compressedBytes.length} >>`;
          this._appendPageObjects(header, compressedBytes, ptW, ptH);
        }
        getCurrentSize() { return this.offset; }
        finish() {
          this.offsets[2] = this.offset;
          const kids = this.pageIds.map(id => `${id} 0 R`).join(" ");
          this._pushStr(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${this.pageIds.length} >>\nendobj\n`);

          const xrefOffset = this.offset;
          const totalObjs = this.nextId;
          this._pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
          for (let id = 1; id < totalObjs; id++) {
            this._pushStr(`${String(this.offsets[id]).padStart(10, "0")} 00000 n \n`);
          }
          this._pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
          return new Blob(this.parts, { type: "application/pdf" });
        }
      }

      function openPdfStreaming(file) {
        class FileRangeTransport extends window.pdfjsLib.PDFDataRangeTransport {
          constructor(f) { super(f.size, null); this.file = f; }
          requestDataRange(begin, end) {
            this.file.slice(begin, end).arrayBuffer().then(buf => {
              this.onDataRange(begin, new Uint8Array(buf));
            });
          }
        }
        return window.pdfjsLib.getDocument({
          isEvalSupported: false,
          range: new FileRangeTransport(file),
          rangeChunkSize: 65536,
          disableAutoFetch: true,
          disableStream: true
        }).promise;
      }

      function classifyItem(item) {
        if (item.status === "scanning" || item.status === "error") return;
        const thresholdKB = Math.max(50, parseInt(el.skipThreshold.value, 10) || 300);
        const detail = `${item.avgKB.toFixed(0)} KB/쪽 · 이미지 ${item.imgRatio}% · 텍스트 ${item.avgChars}자`;

        if (item.avgKB < thresholdKB) {
          item.status = "skip";
          item.reason = `이미 경량 (< ${thresholdKB} KB/쪽) · ${detail}`;
          item.selected = false;
        } else if (item.imgRatio === 0 && item.avgChars >= 40) {
          item.status = "skip";
          item.reason = `디지털 텍스트 원본 · ${detail}`;
          item.selected = false;
        } else if (item.imgRatio > 0 && item.avgChars >= 40) {
          item.status = "warn";
          item.reason = `OCR 스캔본 (텍스트 유실 주의) · ${detail}`;
          item.selected = true;
        } else {
          item.status = "ok";
          item.reason = `고용량 순수 스캔본 · ${detail}`;
          item.selected = true;
        }
      }

      async function preScanFile(file) {
        const doc = await openPdfStreaming(file);
        const numPages = doc.numPages;
        const avgKB = (file.size / 1024) / Math.max(1, numPages);

        const sampleSet = new Set([1, numPages]);
        if (numPages > 2) {
          sampleSet.add(Math.ceil(numPages * 0.25));
          sampleSet.add(Math.ceil(numPages * 0.5));
          sampleSet.add(Math.ceil(numPages * 0.75));
        }
        const samplePages = Array.from(sampleSet).filter(n => n >= 1 && n <= numPages);

        const OPS = window.pdfjsLib.OPS;
        const imgOps = new Set([
          OPS.paintImageXObject,
          OPS.paintJpegXObject,
          OPS.paintInlineImageXObject,
          OPS.paintImageXObjectRepeat
        ]);

        let totalChars = 0;
        let pagesWithImage = 0;

        for (const pNum of samplePages) {
          const page = await doc.getPage(pNum);
          const textContent = await page.getTextContent();
          totalChars += textContent.items.reduce((acc, it) => acc + it.str.replace(/\s+/g, "").length, 0);
          const opList = await page.getOperatorList();
          if (opList.fnArray.some(fn => imgOps.has(fn))) pagesWithImage++;
          page.cleanup();
        }
        await doc.destroy();

        return {
          numPages,
          avgKB,
          avgChars: Math.round(totalChars / samplePages.length),
          imgRatio: Math.round((pagesWithImage / samplePages.length) * 100)
        };
      }

      function renderQueueTable() {
        const hasAny = fileQueue.length > 0 || nonPdfQueue.length > 0;
        el.queueWrap.style.display = hasAny ? "block" : "none";
        el.queueTbody.innerHTML = "";

        let targetCount = 0;
        let skipCount = 0;
        let selectedCount = 0;
        let excludedValidCount = 0;

        fileQueue.forEach(item => {
          if (item.status === "ok" || item.status === "warn") targetCount++;
          else if (item.status === "skip") skipCount++;
          if (item.selected) selectedCount++;
          else if (item.numPages > 0 && item.status !== "error") excludedValidCount++;

          const tr = document.createElement("tr");
          if (item.status === "skip" && !item.selected) tr.className = "row-skip";
          if (item.runState === "running" || item.runState === "copying") tr.className = "row-active";

          let badgeHtml = `<span class="badge badge-info">분석 중</span>`;
          if (item.runState === "running") badgeHtml = `<span class="badge badge-info">압축 중</span>`;
          else if (item.runState === "merging") badgeHtml = `<span class="badge badge-info">병합 중</span>`;
          else if (item.runState === "copying") badgeHtml = `<span class="badge badge-info">복사 중</span>`;
          else if (item.runState === "done") badgeHtml = `<span class="badge badge-ok">압축 완료</span>`;
          else if (item.runState === "copied") badgeHtml = `<span class="badge badge-info">원본 복사됨</span>`;
          else if (item.runState === "skipped_exists") badgeHtml = `<span class="badge badge-warn">이미 존재(건너뜀)</span>`;
          else if (item.runState === "skipped_size") badgeHtml = `<span class="badge badge-warn">절감 미미</span>`;
          else if (item.status === "ok") badgeHtml = `<span class="badge badge-ok">압축 권장</span>`;
          else if (item.status === "warn") badgeHtml = `<span class="badge badge-warn">OCR 주의</span>`;
          else if (item.status === "skip") badgeHtml = `<span class="badge badge-skip">제외됨</span>`;
          else if (item.status === "error") badgeHtml = `<span class="badge badge-skip">오류</span>`;

          const sizePages = item.numPages ? `${formatBytes(item.file.size)} / ${item.numPages}쪽` : formatBytes(item.file.size);
          const showPreviewBtn = item.numPages > 0;
          const dirSubHtml = item.relDir.length ? `<span class="rel-dir-tag">📁 ${item.relDir.join("/")}</span>` : "";

          tr.innerHTML = `
            <td style="text-align:center;">
              <input type="checkbox" data-act="toggle" data-id="${item.id}" ${item.selected ? "checked" : ""} ${item.status === "scanning" || item.status === "error" || isRunning ? "disabled" : ""} />
            </td>
            <td class="file-name-cell" title="${item.relPath}">
              ${item.file.name}${dirSubHtml}
            </td>
            <td>${sizePages}</td>
            <td>${badgeHtml}</td>
            <td class="reason-cell">${item.reason}</td>
            <td style="text-align:center; white-space:nowrap;">
              ${showPreviewBtn ? `<button class="btn-secondary btn-sm" data-act="preview" data-id="${item.id}" ${isRunning ? "disabled" : ""}>미리보기</button>` : ""}
              <button class="btn-danger btn-sm" data-act="del" data-id="${item.id}" ${isRunning ? "disabled" : ""}>삭제</button>
            </td>
          `;
          el.queueTbody.appendChild(tr);
        });

        const willCopyExcl = Boolean(outputDirHandle && el.copyExcludedCheck.checked && excludedValidCount > 0);
        const willCopyNonPdf = Boolean(outputDirHandle && el.copyNonPdfCheck.checked && nonPdfQueue.length > 0);
        const canRun = engineReady && !isRunning && !isScanning && (selectedCount > 0 || willCopyExcl || willCopyNonPdf);

        const nonPdfSummary = nonPdfQueue.length > 0 ? ` · <strong>일반 파일 ${nonPdfQueue.length}개</strong>` : "";
        el.queueSummaryText.innerHTML =
          `<strong>PDF ${fileQueue.length}개</strong> (압축 대상 ${targetCount} · 제외 ${skipCount} · 선택 ${selectedCount}개)${nonPdfSummary}`;
        el.btnStart.disabled = !canRun;

        const btnParts = [];
        if (selectedCount > 0) btnParts.push(`압축 ${selectedCount}개`);
        if (willCopyExcl) btnParts.push(`제외PDF 복사 ${excludedValidCount}개`);
        if (willCopyNonPdf) btnParts.push(`일반파일 복사 ${nonPdfQueue.length}개`);
        el.btnStart.textContent = btnParts.length ? `${btnParts.join(" + ")} 시작` : "선택된 파일 일괄 압축 시작";
      }

      async function addEntriesToQueue(entries) {
        if (!engineReady) return alert("PDF 엔진이 로드되지 않았습니다.");
        if (!entries.length) {
          log("추가할 파일이 없습니다.");
          return;
        }

        entries.sort((a, b) => {
          const pa = [...a.relDir, a.file.name].join("/");
          const pb = [...b.relDir, b.file.name].join("/");
          return pa.localeCompare(pb, undefined, { numeric: true, sensitivity: "base" });
        });

        const pdfEntries = entries.filter(e => e.isPdf);
        const otherEntries = entries.filter(e => !e.isPdf);

        if (otherEntries.length > 0) {
          const newOthers = otherEntries.map(({ file, relDir }) => ({
            id: nextQueueId++,
            file,
            relDir,
            relPath: relDir.length ? `${relDir.join("/")}/${file.name}` : file.name,
            runState: "idle",
            reportNote: ""
          }));
          nonPdfQueue.push(...newOthers);
          log(`PDF 외 일반 파일 ${newOthers.length}개 감지됨 (출력 폴더 지정 후 '일반 파일 함께 복사' 체크 시 복사됨)`);
        }

        if (!pdfEntries.length) {
          renderQueueTable();
          return;
        }

        const newItems = pdfEntries.map(({ file, relDir }) => ({
          id: nextQueueId++,
          file,
          relDir,
          relPath: relDir.length ? `${relDir.join("/")}/${file.name}` : file.name,
          numPages: 0,
          avgKB: 0,
          imgRatio: 0,
          avgChars: 0,
          status: "scanning",
          reason: "사전 분석 대기 중...",
          selected: false,
          runState: "idle",
          resultBytes: null,
          reportNote: ""
        }));

        fileQueue.push(...newItems);
        isScanning = true;
        log(`총 ${newItems.length}개 PDF 파일 탐색 완료 — 사전 분석 시작`);
        renderQueueTable();

        for (const item of newItems) {
          item.reason = "사전 분석 중...";
          renderQueueTable();
          try {
            const res = await preScanFile(item.file);
            Object.assign(item, res);
            item.status = "ok";
            classifyItem(item);
            log(`사전 분석 [${item.status.toUpperCase()}]: ${item.relPath} (${item.reason})`);
          } catch (err) {
            item.status = "error";
            item.reason = "분석 오류: " + err.message;
            item.selected = false;
            log(`사전 분석 오류: ${item.relPath} - ${err.message}`);
          }
          renderQueueTable();
        }

        isScanning = false;
        renderQueueTable();

        if (!previewTargetItem) {
          const firstValid = fileQueue.find(it => it.numPages > 0);
          if (firstValid) selectPreviewTarget(firstValid);
        }
      }

      function packRgbaTo1Bit(rgba, width, height, threshold) {
        const rowBytes = Math.ceil(width / 8);
        const packed = new Uint8Array(rowBytes * height);
        for (let y = 0; y < height; y++) {
          const rowOff = y * rowBytes;
          const pxRowOff = y * width * 4;
          for (let x = 0; x < width; x++) {
            const p = pxRowOff + x * 4;
            const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
            if (lum >= threshold) packed[rowOff + (x >> 3)] |= (0x80 >> (x & 7));
          }
        }
        return packed;
      }

      function applyGrayscale(ctx, width, height) {
        const imgData = ctx.getImageData(0, 0, width, height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const g = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
          d[i] = d[i + 1] = d[i + 2] = g;
        }
        ctx.putImageData(imgData, 0, 0);
      }

      async function drawBlobToCanvas(blob, targetCanvas) {
        const ctx = targetCanvas.getContext("2d");
        if (typeof createImageBitmap === "function") {
          const bmp = await createImageBitmap(blob);
          ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
          ctx.drawImage(bmp, 0, 0);
          bmp.close();
        } else {
          const url = URL.createObjectURL(blob);
          await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
              ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
              ctx.drawImage(img, 0, 0);
              URL.revokeObjectURL(url);
              resolve();
            };
            img.onerror = err => { URL.revokeObjectURL(url); reject(err); };
            img.src = url;
          });
        }
      }

      function selectPreviewTarget(item) {
        previewTargetItem = item;
        el.previewFileName.textContent = item.relPath;
        el.previewPageNum.value = 1;
        el.previewPageNum.max = item.numPages;
        el.previewCard.style.display = "block";
        loadPreviewPage();
      }

      async function loadPreviewPage() {
        if (!previewTargetItem || !engineReady) return;
        const targetDpi = parseInt(el.dpiSelect.value, 10);
        const pNum = Math.min(previewTargetItem.numPages, Math.max(1, parseInt(el.previewPageNum.value, 10) || 1));
        el.previewPageNum.value = pNum;

        if (
          previewCache.file === previewTargetItem.file &&
          previewCache.pageNum === pNum &&
          previewCache.dpi === targetDpi &&
          previewCache.rgba
        ) {
          applyPreviewEffect(true);
          return;
        }

        el.previewStatus.textContent = `${pNum}페이지 렌더링 중 (${targetDpi} DPI)...`;
        el.previewSizeInfo.textContent = "";

        let doc = null;
        try {
          doc = await openPdfStreaming(previewTargetItem.file);
          const page = await doc.getPage(pNum);
          const vp = page.getViewport({ scale: targetDpi / 72 });
          const w = Math.max(1, Math.round(vp.width));
          const h = Math.max(1, Math.round(vp.height));

          previewOffscreen.width = w;
          previewOffscreen.height = h;
          const offCtx = previewOffscreen.getContext("2d", { willReadFrequently: true });
          offCtx.fillStyle = "#ffffff";
          offCtx.fillRect(0, 0, w, h);
          await page.render({ canvasContext: offCtx, viewport: vp }).promise;

          const imgData = offCtx.getImageData(0, 0, w, h);
          previewCache = {
            file: previewTargetItem.file,
            pageNum: pNum,
            dpi: targetDpi,
            width: w,
            height: h,
            rgba: new Uint8ClampedArray(imgData.data)
          };
          page.cleanup();

          el.previewCanvas.width = w;
          el.previewCanvas.height = h;
          applyPreviewEffect(true);
        } catch (err) {
          el.previewStatus.textContent = "미리보기 오류: " + err.message;
        } finally {
          if (doc) await doc.destroy();
        }
      }

      function formatEstimateText(pageBytes) {
        if (!previewTargetItem) return `이 페이지: ${formatBytes(pageBytes)}`;
        const estTotal = pageBytes * previewTargetItem.numPages;
        const ratio = ((1 - estTotal / previewTargetItem.file.size) * 100).toFixed(0);
        const ratioStr = estTotal < previewTargetItem.file.size ? `약 ${ratio}% 절감 예상` : "원본보다 커짐 주의";
        return `이 페이지: ${formatBytes(pageBytes)} · 전체 예상: ~${formatBytes(estTotal)} (${ratioStr})`;
      }

      function applyPreviewEffect(immediate = false) {
        if (!previewCache.rgba) return;
        const mode = el.colorSelect.value;
        const { width, height, rgba, pageNum, dpi } = previewCache;
        const seq = ++previewRenderSeq;

        if (mode === "bw_flate") {
          const threshold = parseInt(el.thresholdRange.value, 10);
          const ctx = el.previewCanvas.getContext("2d");
          const out = ctx.createImageData(width, height);
          const dst = out.data;

          for (let i = 0; i < rgba.length; i += 4) {
            const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
            const v = lum >= threshold ? 255 : 0;
            dst[i] = dst[i + 1] = dst[i + 2] = v;
            dst[i + 3] = 255;
          }
          ctx.putImageData(out, 0, 0);
          el.previewStatus.textContent = `${pageNum}페이지 미리보기 · 1-bit 흑백 (${dpi} DPI, 임계값 ${threshold})`;

          clearTimeout(previewTimer);
          previewTimer = setTimeout(async () => {
            if (seq !== previewRenderSeq) return;
            try {
              const packed = packRgbaTo1Bit(rgba, width, height, threshold);
              const compressed = await zlibCompress(packed);
              if (seq === previewRenderSeq) {
                el.previewSizeInfo.textContent = formatEstimateText(compressed.length);
              }
            } catch (_) {
              if (seq === previewRenderSeq) el.previewSizeInfo.textContent = "";
            }
          }, immediate ? 0 : 160);
          return;
        }

        const qualityPct = parseInt(el.qualityRange.value, 10);
        const quality = qualityPct / 100;
        const modeName = mode === "gray" ? "회색조 JPEG" : "컬러 JPEG";
        el.previewStatus.textContent = `${pageNum}페이지 압축 미리보기 계산 중... (${modeName}, ${dpi} DPI, 품질 ${qualityPct}%)`;

        clearTimeout(previewTimer);
        previewTimer = setTimeout(async () => {
          if (seq !== previewRenderSeq) return;
          try {
            previewOffscreen.width = width;
            previewOffscreen.height = height;
            const offCtx = previewOffscreen.getContext("2d");
            const imgData = offCtx.createImageData(width, height);

            if (mode === "gray") {
              const dst = imgData.data;
              for (let i = 0; i < rgba.length; i += 4) {
                const g = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) | 0;
                dst[i] = dst[i + 1] = dst[i + 2] = g;
                dst[i + 3] = 255;
              }
            } else {
              imgData.data.set(rgba);
            }
            offCtx.putImageData(imgData, 0, 0);

            const jpegBlob = await new Promise(resolve => previewOffscreen.toBlob(resolve, "image/jpeg", quality));
            if (seq !== previewRenderSeq) return;

            await drawBlobToCanvas(jpegBlob, el.previewCanvas);
            if (seq !== previewRenderSeq) return;

            el.previewStatus.textContent = `${pageNum}페이지 미리보기 · ${modeName} (${dpi} DPI, 품질 ${qualityPct}%)`;
            el.previewSizeInfo.textContent = formatEstimateText(jpegBlob.size);
          } catch (err) {
            if (seq === previewRenderSeq) {
              el.previewStatus.textContent = "미리보기 인코딩 오류: " + err.message;
            }
          }
        }, immediate ? 0 : 120);
      }

      function updateModeUI() {
        const isFlate = el.colorSelect.value === "bw_flate";
        el.qualityBox.style.display = isFlate ? "none" : "block";
        el.thresholdBox.style.display = isFlate ? "block" : "none";

        if (previewTargetItem && fileQueue.includes(previewTargetItem)) {
          el.previewCard.style.display = "block";
          applyPreviewEffect(true);
        } else {
          const firstValid = fileQueue.find(it => it.numPages > 0);
          if (firstValid) selectPreviewTarget(firstValid);
          else el.previewCard.style.display = "none";
        }
      }

      function parsePageRange(input, maxPage) {
        const trimmed = input.trim();
        if (!trimmed) return Array.from({ length: maxPage }, (_, i) => i + 1);
        const pages = new Set();
        for (const part of trimmed.split(",")) {
          const p = part.trim();
          if (!p) continue;
          if (p.includes("-")) {
            const [a, b] = p.split("-").map(n => parseInt(n.trim(), 10));
            if (isNaN(a) || isNaN(b)) continue;
            const start = Math.max(1, Math.min(a, b));
            const end = Math.min(maxPage, Math.max(a, b));
            for (let i = start; i <= end; i++) pages.add(i);
          } else {
            const n = parseInt(p, 10);
            if (!isNaN(n) && n >= 1 && n <= maxPage) pages.add(n);
          }
        }
        return Array.from(pages).sort((a, b) => a - b);
      }

      el.queueTbody.addEventListener("click", e => {
        const target = e.target;
        const id = parseInt(target.dataset.id, 10);
        if (!id) return;
        const idx = fileQueue.findIndex(it => it.id === id);
        if (idx === -1) return;

        if (target.dataset.act === "toggle") {
          fileQueue[idx].selected = target.checked;
          renderQueueTable();
        } else if (target.dataset.act === "preview") {
          selectPreviewTarget(fileQueue[idx]);
        } else if (target.dataset.act === "del") {
          if (previewTargetItem === fileQueue[idx]) {
            previewTargetItem = null;
            el.previewCard.style.display = "none";
          }
          fileQueue.splice(idx, 1);
          renderQueueTable();
        }
      });

      el.btnSelectTargets.addEventListener("click", () => {
        fileQueue.forEach(it => { it.selected = (it.status === "ok" || it.status === "warn"); });
        renderQueueTable();
      });
      el.btnSelectAll.addEventListener("click", () => {
        fileQueue.forEach(it => { if (it.status !== "scanning" && it.status !== "error") it.selected = true; });
        renderQueueTable();
      });
      el.btnClearQueue.addEventListener("click", () => {
        if (isRunning) return;
        fileQueue = [];
        nonPdfQueue = [];
        previewTargetItem = null;
        el.previewCard.style.display = "none";
        renderQueueTable();
        log("대기 목록(PDF 및 일반 파일)을 비웠습니다.");
      });

      el.skipThreshold.addEventListener("change", () => {
        fileQueue.forEach(it => classifyItem(it));
        renderQueueTable();
      });

      el.colorSelect.addEventListener("change", updateModeUI);
      el.dpiSelect.addEventListener("change", () => {
        if (previewTargetItem) loadPreviewPage();
      });
      el.qualityRange.addEventListener("input", () => {
        el.qualityVal.textContent = el.qualityRange.value;
        applyPreviewEffect(false);
      });
      el.thresholdRange.addEventListener("input", () => {
        el.thresholdVal.textContent = el.thresholdRange.value;
        applyPreviewEffect(false);
      });
      el.previewZoomCheck.addEventListener("change", () => {
        el.previewCanvas.classList.toggle("zoom-100", el.previewZoomCheck.checked);
      });
      el.btnRefreshPreview.addEventListener("click", loadPreviewPage);

      el.btnPickFiles.addEventListener("click", () => el.fileInput.click());
      el.btnPickFolder.addEventListener("click", () => el.folderInput.click());
      el.fileInput.addEventListener("change", e => {
        addEntriesToQueue(extractInputFiles(e.target.files));
        e.target.value = "";
      });
      el.folderInput.addEventListener("change", e => {
        addEntriesToQueue(extractInputFiles(e.target.files));
        e.target.value = "";
      });
      el.dropzone.addEventListener("dragover", e => { e.preventDefault(); el.dropzone.classList.add("dragover"); });
      el.dropzone.addEventListener("dragleave", () => el.dropzone.classList.remove("dragover"));
      el.dropzone.addEventListener("drop", async e => {
        e.preventDefault();
        el.dropzone.classList.remove("dragover");
        const entries = await extractDroppedEntries(e.dataTransfer);
        addEntriesToQueue(entries);
      });

      el.btnStop.addEventListener("click", () => {
        if (isRunning) {
          cancelRequested = true;
          log("중단 요청됨... 진행 중인 페이지 처리 후 종료합니다.");
        }
      });

      // --- 병렬 청크 압축 함수 ---
      async function compressChunkParallel({
        pdfDoc, chunkPages, scale, colorMode, quality, bwThreshold,
        workerPool, writer, onPageDone
      }) {
        const concurrency = workerPool ? workerPool.size : 1;

        if (!workerPool || concurrency <= 1) {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d", { willReadFrequently: colorMode !== "color" });
          try {
            for (let i = 0; i < chunkPages.length; i++) {
              if (cancelRequested) break;
              const page = await pdfDoc.getPage(chunkPages[i]);
              const baseVp = page.getViewport({ scale: 1.0 });
              const renderVp = page.getViewport({ scale });
              canvas.width = Math.max(1, Math.round(renderVp.width));
              canvas.height = Math.max(1, Math.round(renderVp.height));
              ctx.fillStyle = "#ffffff";
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              await page.render({ canvasContext: ctx, viewport: renderVp }).promise;

              if (colorMode === "bw_flate") {
                const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                const packed = packRgbaTo1Bit(rgba, canvas.width, canvas.height, bwThreshold);
                const compressed = await zlibCompress(packed);
                writer.addFlate1BitPage(compressed, canvas.width, canvas.height, baseVp.width, baseVp.height);
              } else {
                if (colorMode === "gray") applyGrayscale(ctx, canvas.width, canvas.height);
                const jpegBlob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
                const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
                writer.addJpegPage(jpegBytes, canvas.width, canvas.height, baseVp.width, baseVp.height);
              }
              page.cleanup();
              onPageDone();
              await new Promise(r => setTimeout(r, 0));
            }
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
          return;
        }

        const completedMap = new Map();
        let nextWriteIdx = 0;
        const inFlight = new Set();

        function flushOrdered() {
          while (completedMap.has(nextWriteIdx)) {
            const res = completedMap.get(nextWriteIdx);
            completedMap.delete(nextWriteIdx);
            if (colorMode === "bw_flate") {
              writer.addFlate1BitPage(res.bytes, res.pxW, res.pxH, res.ptW, res.ptH);
            } else {
              writer.addJpegPage(res.bytes, res.pxW, res.pxH, res.ptW, res.ptH);
            }
            nextWriteIdx++;
            onPageDone();
          }
        }

        for (let i = 0; i < chunkPages.length; i++) {
          if (cancelRequested) break;
          if (inFlight.size >= concurrency) await Promise.race(inFlight);
          if (cancelRequested) break;

          const page = await pdfDoc.getPage(chunkPages[i]);
          const baseVp = page.getViewport({ scale: 1.0 });
          const renderVp = page.getViewport({ scale });
          const pxW = Math.max(1, Math.round(renderVp.width));
          const pxH = Math.max(1, Math.round(renderVp.height));

          const off = new OffscreenCanvas(pxW, pxH);
          const ctx = off.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, pxW, pxH);
          await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
          page.cleanup();

          const bitmap = off.transferToImageBitmap();
          const idx = i;

          const task = workerPool
            .encode(bitmap, pxW, pxH, colorMode, quality, bwThreshold)
            .then(bytes => {
              completedMap.set(idx, { bytes, pxW, pxH, ptW: baseVp.width, ptH: baseVp.height });
              flushOrdered();
            });

          inFlight.add(task);
          task.finally(() => inFlight.delete(task));
        }

        if (inFlight.size > 0) await Promise.all(inFlight);
        flushOrdered();
      }

      // --- 일괄 작업 실행 (이어하기 건너뛰기 + PDF 압축 + 제외 복사 + 일반 파일 복사 + CSV) ---
      el.btnStart.addEventListener("click", async () => {
        const targets = fileQueue.filter(it => it.selected && it.numPages > 0);
        const skipExisting = Boolean(outputDirHandle && el.skipExistingCheck.checked);
        const copyExcluded = Boolean(outputDirHandle && el.copyExcludedCheck.checked);
        const copyNonPdf = Boolean(outputDirHandle && el.copyNonPdfCheck.checked);
        const saveCsv = el.saveCsvCheck.checked;

        const excludedItems = copyExcluded
          ? fileQueue.filter(it => !it.selected && it.numPages > 0 && it.status !== "error")
          : [];
        const otherCopyItems = copyNonPdf ? nonPdfQueue : [];

        if ((!targets.length && !excludedItems.length && !otherCopyItems.length) || !engineReady || isRunning) return;

        fileQueue.forEach(it => { it.runState = "idle"; it.resultBytes = null; it.reportNote = ""; });
        nonPdfQueue.forEach(it => { it.runState = "idle"; it.reportNote = ""; });

        const targetDpi = parseInt(el.dpiSelect.value, 10);
        const colorMode = el.colorSelect.value;
        const quality = parseInt(el.qualityRange.value, 10) / 100;
        const bwThreshold = parseInt(el.thresholdRange.value, 10);
        const splitSize = Math.max(0, parseInt(el.splitSize.value, 10) || 0);
        const autoMerge = el.autoMergeCheck.checked;
        const workerCount = supportsParallelWorker ? parseInt(el.workerSelect.value, 10) : 1;
        const scale = targetDpi / 72;
        const rangeTag = el.pageRange.value.trim() ? `_p${el.pageRange.value.trim().replace(/\s+/g, "")}` : "";

        isRunning = true;
        cancelRequested = false;
        el.btnStart.disabled = true;
        el.btnStop.disabled = false;
        el.progressWrap.style.display = "block";
        renderQueueTable();

        const workerPool = (targets.length > 0 && workerCount > 1) ? new EncoderWorkerPool(workerCount) : null;
        const batchT0 = performance.now();
        let batchOrigBytes = 0;
        let batchOutBytes = 0;
        let completedFiles = 0;
        let copiedPdfFiles = 0;
        let copiedOtherFiles = 0;
        let skippedExistingFiles = 0;

        const saveModeLabel = outputDirHandle ? `폴더 저장("${outputDirHandle.name}"${skipExisting ? ", 이어하기 활성" : ""})` : "브라우저 다운로드";
        const splitLabel = splitSize > 0 ? `${splitSize}쪽 분할${autoMerge ? "+자동병합" : ""}` : "단일";
        log(`=== 일괄 작업 시작: 압축 ${targets.length}개 · 제외PDF복사 ${excludedItems.length}개 · 일반파일복사 ${otherCopyItems.length}개 | 워커 ${workerCount}개 | ${splitLabel} | ${saveModeLabel} ===`);

        try {
          // 1) 선택된 PDF 병렬 압축
          for (let fIdx = 0; fIdx < targets.length; fIdx++) {
            if (cancelRequested) break;
            const item = targets[fIdx];

            const pages = parsePageRange(el.pageRange.value, item.numPages);
            if (!pages.length) {
              item.runState = "idle";
              continue;
            }

            const baseName = item.file.name.replace(/\.pdf$/i, "");
            const modeTag = colorMode === "bw_flate" ? `1bit_t${bwThreshold}` : `${targetDpi}dpi`;
            const chunkSize = splitSize > 0 ? splitSize : pages.length;
            const totalParts = Math.ceil(pages.length / chunkSize);
            const useAutoMerge = autoMerge && totalParts > 1;

            // 이어하기 검사 (단일 결과 파일인 경우 PDF를 열기 전에 바로 확인)
            if (skipExisting && (useAutoMerge || totalParts === 1)) {
              const expectedName = `${baseName}_${modeTag}${rangeTag}.pdf`;
              const check = await checkFileExistsInFolder(expectedName, item.relDir);
              if (check.exists) {
                item.runState = "skipped_exists";
                item.resultBytes = check.size;
                item.reportNote = `이미 존재하여 건너뜀 (${expectedName})`;
                skippedExistingFiles++;
                log(`[건너뜀 - 이미 존재] ${item.relPath} → ${expectedName} (${formatBytes(check.size)})`);
                renderQueueTable();
                continue;
              }
            }

            item.runState = "running";
            renderQueueTable();

            el.progressBar.max = pages.length;
            el.progressBar.value = 0;

            let fileOutBytes = 0;
            let partIndex = 1;
            let processedCount = 0;
            let skippedPartsCount = 0;
            let pdfDoc = null;
            let partBlobs = [];

            const fileT0 = performance.now();
            log(`[${fIdx + 1}/${targets.length}] 병렬 압축 시작: ${item.relPath} (${pages.length}쪽, 워커 ${workerCount}개)`);

            try {
              pdfDoc = await openPdfStreaming(item.file);

              for (let start = 0; start < pages.length; start += chunkSize) {
                if (cancelRequested) break;

                const chunkPages = pages.slice(start, start + chunkSize);
                const firstP = chunkPages[0];
                const lastP = chunkPages[chunkPages.length - 1];

                // 수동 분할 저장 모드에서 파트별 이어하기 검사
                if (skipExisting && !useAutoMerge && totalParts > 1) {
                  const partTag = `_part${String(partIndex).padStart(2, "0")}_p${firstP}-${lastP}`;
                  const expectedPartName = `${baseName}_${modeTag}${partTag}.pdf`;
                  const check = await checkFileExistsInFolder(expectedPartName, item.relDir);
                  if (check.exists) {
                    fileOutBytes += check.size;
                    processedCount += chunkPages.length;
                    skippedPartsCount++;
                    el.progressBar.value = processedCount;
                    log(`  · 파트 ${partIndex}/${totalParts} 건너뜀 (이미 존재: ${expectedPartName})`);
                    partIndex++;
                    continue;
                  }
                }

                let writer = new SimplePdfWriter();

                await compressChunkParallel({
                  pdfDoc, chunkPages, scale, colorMode, quality, bwThreshold,
                  workerPool, writer,
                  onPageDone: () => {
                    processedCount++;
                    el.progressBar.value = processedCount;
                    const pct = ((processedCount / pages.length) * 100).toFixed(1);
                    el.statusText.textContent =
                      `파일 ${fIdx + 1}/${targets.length} (${item.relPath}) · 파트 ${partIndex}/${totalParts} · ${processedCount}/${pages.length}쪽 (${pct}%)`;
                    el.sizeEstimate.textContent = `현재 파트: ${formatBytes(writer.getCurrentSize())}`;
                  }
                });

                if (cancelRequested) break;

                const outBlob = writer.finish();
                writer = null;

                if (useAutoMerge) {
                  partBlobs.push(outBlob);
                  log(`  · 파트 ${partIndex}/${totalParts} 완료 (${formatBytes(outBlob.size)})`);
                } else {
                  fileOutBytes += outBlob.size;

                  if (totalParts === 1 && !el.pageRange.value.trim() && outBlob.size >= item.file.size * 0.9) {
                    item.resultBytes = outBlob.size;
                    if (copyExcluded) {
                      const ok = await writeBlobToFolderOnly(item.file, item.file.name, item.relDir);
                      if (ok) {
                        item.runState = "copied";
                        item.reportNote = "압축 절감률 10% 미만으로 원본 복사";
                        copiedPdfFiles++;
                        log(`[절감 미미 → 원본 복사] ${item.relPath} (${formatBytes(item.file.size)})`);
                      } else {
                        item.runState = "skipped_size";
                        item.reportNote = "압축 절감률 10% 미만 (저장 생략)";
                      }
                    } else {
                      item.runState = "skipped_size";
                      item.reportNote = "압축 절감률 10% 미만 (저장 생략)";
                      log(`[저장 생략] ${item.relPath}: 결과(${formatBytes(outBlob.size)})가 원본 대비 10% 미만 절감`);
                    }
                    break;
                  }

                  const partTag = totalParts > 1 ? `_part${String(partIndex).padStart(2, "0")}_p${firstP}-${lastP}` : "";
                  const outName = `${baseName}_${modeTag}${totalParts === 1 ? rangeTag : partTag}.pdf`;
                  const savedBy = await saveOutputBlob(outBlob, outName, item.relDir);
                  const outRel = item.relDir.length ? `${item.relDir.join("/")}/${outName}` : outName;
                  const fSec = ((performance.now() - fileT0) / 1000).toFixed(1);
                  log(`  → ${savedBy === "folder" ? "폴더 저장" : "다운로드"}: ${outRel} (${formatBytes(outBlob.size)}, ${fSec}초)`);

                  if (savedBy === "download" && start + chunkSize < pages.length) {
                    await new Promise(r => setTimeout(r, 350));
                  }
                }

                partIndex++;
              }

              if (!cancelRequested && useAutoMerge && partBlobs.length > 0) {
                item.runState = "merging";
                renderQueueTable();
                el.statusText.textContent = `파일 ${fIdx + 1}/${targets.length} (${item.relPath}) · ${partBlobs.length}개 파트 자동 병합 중...`;

                const mergedBlob = await mergePartBlobs(partBlobs, (cur, tot) => {
                  el.sizeEstimate.textContent = `병합 진행: ${cur} / ${tot} 파트`;
                });
                partBlobs = [];
                fileOutBytes = mergedBlob.size;

                if (!el.pageRange.value.trim() && mergedBlob.size >= item.file.size * 0.9) {
                  item.resultBytes = mergedBlob.size;
                  if (copyExcluded) {
                    const ok = await writeBlobToFolderOnly(item.file, item.file.name, item.relDir);
                    if (ok) {
                      item.runState = "copied";
                      item.reportNote = "병합 후 절감률 10% 미만으로 원본 복사";
                      copiedPdfFiles++;
                      log(`[절감 미미 → 원본 복사] ${item.relPath} (${formatBytes(item.file.size)})`);
                    } else {
                      item.runState = "skipped_size";
                      item.reportNote = "병합 후 절감률 10% 미만 (저장 생략)";
                    }
                  } else {
                    item.runState = "skipped_size";
                    item.reportNote = "병합 후 절감률 10% 미만 (저장 생략)";
                    log(`[저장 생략] ${item.relPath}: 병합 결과(${formatBytes(mergedBlob.size)})가 원본 대비 10% 미만 절감`);
                  }
                } else {
                  const outName = `${baseName}_${modeTag}${rangeTag}.pdf`;
                  const savedBy = await saveOutputBlob(mergedBlob, outName, item.relDir);
                  const outRel = item.relDir.length ? `${item.relDir.join("/")}/${outName}` : outName;
                  const fileRatio = ((1 - mergedBlob.size / item.file.size) * 100).toFixed(1);
                  const fSec = ((performance.now() - fileT0) / 1000).toFixed(1);
                  log(`  → 자동 병합 완료 (${savedBy === "folder" ? "폴더 저장" : "다운로드"}): ${outRel} (${formatBytes(mergedBlob.size)}, ${fileRatio}% 절감, ${fSec}초)`);
                }
              }

              if (!cancelRequested && item.runState !== "skipped_size" && item.runState !== "copied") {
                if (!useAutoMerge && totalParts > 1 && skippedPartsCount === totalParts) {
                  item.runState = "skipped_exists";
                  item.resultBytes = fileOutBytes;
                  item.reportNote = `모든 파트(${totalParts}개) 이미 존재하여 건너뜀`;
                  skippedExistingFiles++;
                } else {
                  item.runState = "done";
                  item.resultBytes = fileOutBytes;
                  item.reportNote = `${targetDpi} DPI / ${colorMode === "bw_flate" ? "1-bit Flate(t=" + bwThreshold + ")" : colorMode + "(q=" + Math.round(quality * 100) + "%)"}`;
                  completedFiles++;
                  batchOrigBytes += item.file.size;
                  batchOutBytes += fileOutBytes;
                }
              } else if (cancelRequested) {
                item.runState = "idle";
              }
            } catch (err) {
              item.status = "error";
              item.reason = "압축/병합 오류: " + err.message;
              item.reportNote = item.reason;
              item.runState = "idle";
              log(`[오류] ${item.relPath}: ${err.message}`);
            } finally {
              partBlobs = [];
              if (pdfDoc) await pdfDoc.destroy();
              renderQueueTable();
            }

            if (!cancelRequested && !outputDirHandle && fIdx + 1 < targets.length) {
              await new Promise(r => setTimeout(r, 350));
            }
          }

          // 2) 변환 제외된 PDF 원본 단순 복사
          if (!cancelRequested && copyExcluded && excludedItems.length > 0) {
            el.progressBar.max = excludedItems.length;
            el.progressBar.value = 0;
            log(`--- 변환 제외 PDF ${excludedItems.length}개 원본 복사 시작 ---`);

            for (let i = 0; i < excludedItems.length; i++) {
              if (cancelRequested) break;
              const item = excludedItems[i];

              if (skipExisting) {
                const check = await checkFileExistsInFolder(item.file.name, item.relDir);
                if (check.exists) {
                  item.runState = "skipped_exists";
                  item.resultBytes = check.size;
                  item.reportNote = "출력 폴더에 원본이 이미 존재하여 건너뜀";
                  skippedExistingFiles++;
                  el.progressBar.value = i + 1;
                  log(`  · 건너뜀 (이미 존재): ${item.relPath}`);
                  renderQueueTable();
                  continue;
                }
              }

              item.runState = "copying";
              renderQueueTable();
              el.statusText.textContent = `제외 PDF 원본 복사 (${i + 1}/${excludedItems.length}): ${item.relPath}`;
              el.sizeEstimate.textContent = formatBytes(item.file.size);

              try {
                const ok = await writeBlobToFolderOnly(item.file, item.file.name, item.relDir);
                if (ok) {
                  item.runState = "copied";
                  item.reportNote = `제외 PDF 원본 복사 (${item.reason})`;
                  copiedPdfFiles++;
                  log(`  → PDF 원본 복사: ${item.relPath} (${formatBytes(item.file.size)})`);
                } else {
                  item.runState = "idle";
                }
              } catch (err) {
                item.runState = "idle";
                item.reportNote = "복사 오류: " + err.message;
                log(`  [복사 오류] ${item.relPath}: ${err.message}`);
              }
              el.progressBar.value = i + 1;
              renderQueueTable();
              await new Promise(r => setTimeout(r, 0));
            }
          }

          // 3) PDF 외 일반 파일 원본 단순 복사 (하위 폴더 구조 유지)
          if (!cancelRequested && copyNonPdf && otherCopyItems.length > 0) {
            el.progressBar.max = otherCopyItems.length;
            el.progressBar.value = 0;
            log(`--- PDF 외 일반 파일 ${otherCopyItems.length}개 복사 시작 (폴더 구조 유지) ---`);

            for (let i = 0; i < otherCopyItems.length; i++) {
              if (cancelRequested) break;
              const item = otherCopyItems[i];

              if (skipExisting) {
                const check = await checkFileExistsInFolder(item.file.name, item.relDir);
                if (check.exists) {
                  item.runState = "skipped_exists";
                  item.reportNote = "출력 폴더에 이미 존재하여 건너뜀";
                  skippedExistingFiles++;
                  el.progressBar.value = i + 1;
                  log(`  · 일반 파일 건너뜀 (이미 존재): ${item.relPath}`);
                  continue;
                }
              }

              el.statusText.textContent = `일반 파일 복사 (${i + 1}/${otherCopyItems.length}): ${item.relPath}`;
              el.sizeEstimate.textContent = formatBytes(item.file.size);

              try {
                const ok = await writeBlobToFolderOnly(item.file, item.file.name, item.relDir);
                if (ok) {
                  item.runState = "copied";
                  item.reportNote = "폴더 구조 유지 복사";
                  copiedOtherFiles++;
                  log(`  → 일반 파일 복사: ${item.relPath} (${formatBytes(item.file.size)})`);
                }
              } catch (err) {
                item.reportNote = "복사 오류: " + err.message;
                log(`  [일반 파일 복사 오류] ${item.relPath}: ${err.message}`);
              }
              el.progressBar.value = i + 1;
              await new Promise(r => setTimeout(r, 0));
            }
          }

          // 4) 결과 요약 CSV 리포트 자동 저장
          if (saveCsv && (fileQueue.length > 0 || nonPdfQueue.length > 0)) {
            try {
              const csvBlob = buildCsvReportBlob(fileQueue, nonPdfQueue);
              const csvName = `PDF_압축결과리포트_${getTimestampTag()}.csv`;
              const savedBy = await saveOutputBlob(csvBlob, csvName, []);
              log(`📊 결과 리포트 저장 완료 (${savedBy === "folder" ? "출력 폴더" : "다운로드"}): ${csvName}`);
            } catch (err) {
              log(`[CSV 리포트 저장 오류] ${err.message}`);
            }
          }

          const elapsed = ((performance.now() - batchT0) / 1000).toFixed(1);
          const totalCopied = copiedPdfFiles + copiedOtherFiles;
          const skipMsg = skippedExistingFiles > 0 ? ` · 건너뜀 ${skippedExistingFiles}개` : "";
          if (cancelRequested) {
            el.statusText.textContent = `중단됨 (압축 ${completedFiles}개 · 복사 ${totalCopied}개${skipMsg}, ${elapsed}초)`;
            log(`=== 일괄 작업 중단됨 (압축 ${completedFiles}개, PDF 복사 ${copiedPdfFiles}개, 일반파일 복사 ${copiedOtherFiles}개${skipMsg}) ===`);
          } else {
            const ratio = batchOrigBytes > 0 ? ((1 - batchOutBytes / batchOrigBytes) * 100).toFixed(1) : "0.0";
            el.statusText.textContent = `작업 완료: 압축 ${completedFiles}개 · 복사 ${totalCopied}개${skipMsg} (${elapsed}초)`;
            el.sizeEstimate.textContent = batchOrigBytes > 0 ? `압축 평균 절감률: ${ratio}%` : "";
            log(`=== 일괄 작업 완료: 압축 ${completedFiles}개 (${formatBytes(batchOrigBytes)} → ${formatBytes(batchOutBytes)}, ${ratio}% 절감), 제외PDF 복사 ${copiedPdfFiles}개, 일반파일 복사 ${copiedOtherFiles}개${skipMsg} (${elapsed}초) ===`);
          }
        } finally {
          if (workerPool) workerPool.terminate();
          isRunning = false;
          el.btnStop.disabled = true;
          renderQueueTable();
        }
      });

      // --- 탭 2: 수동 분할 PDF 병합 로직 ---
      function renderMergeList() {
        el.mergeList.innerHTML = "";
        const hasFiles = mergeFiles.length > 0;
        el.mergeList.style.display = hasFiles ? "block" : "none";
        el.btnMergeStart.disabled = mergeFiles.length < 2 || !engineReady;
        el.btnMergeSort.disabled = mergeFiles.length < 2;
        el.btnMergeClear.disabled = !hasFiles;

        mergeFiles.forEach((file, idx) => {
          const row = document.createElement("div");
          row.className = "merge-item";
          row.innerHTML = `
            <span class="merge-name"><strong>${idx + 1}.</strong> ${file.name}</span>
            <span class="merge-size">${formatBytes(file.size)}</span>
            <div class="merge-ctrl">
              <button class="btn-secondary btn-sm" data-act="up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""}>▲</button>
              <button class="btn-secondary btn-sm" data-act="down" data-idx="${idx}" ${idx === mergeFiles.length - 1 ? "disabled" : ""}>▼</button>
              <button class="btn-danger btn-sm" data-act="del" data-idx="${idx}">삭제</button>
            </div>
          `;
          el.mergeList.appendChild(row);
        });
      }

      function addMergeFiles(fileList) {
        const added = Array.from(fileList).filter(f => f.name.toLowerCase().endsWith(".pdf"));
        if (!added.length) return;
        mergeFiles.push(...added);
        mergeFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
        renderMergeList();
        log(`병합 목록에 ${added.length}개 파일 추가됨 (총 ${mergeFiles.length}개)`);
      }

      el.mergeList.addEventListener("click", e => {
        const btn = e.target.closest("button");
        if (!btn) return;
        const idx = parseInt(btn.dataset.idx, 10);
        const act = btn.dataset.act;
        if (act === "up" && idx > 0) [mergeFiles[idx - 1], mergeFiles[idx]] = [mergeFiles[idx], mergeFiles[idx - 1]];
        else if (act === "down" && idx < mergeFiles.length - 1) [mergeFiles[idx + 1], mergeFiles[idx]] = [mergeFiles[idx], mergeFiles[idx + 1]];
        else if (act === "del") mergeFiles.splice(idx, 1);
        renderMergeList();
      });

      el.mergeDropzone.addEventListener("click", () => el.mergeFileInput.click());
      el.mergeFileInput.addEventListener("change", e => { addMergeFiles(e.target.files); e.target.value = ""; });
      el.mergeDropzone.addEventListener("dragover", e => { e.preventDefault(); el.mergeDropzone.classList.add("dragover"); });
      el.mergeDropzone.addEventListener("dragleave", () => el.mergeDropzone.classList.remove("dragover"));
      el.mergeDropzone.addEventListener("drop", e => {
        e.preventDefault();
        el.mergeDropzone.classList.remove("dragover");
        addMergeFiles(e.dataTransfer.files);
      });

      el.btnMergeSort.addEventListener("click", () => {
        mergeFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
        renderMergeList();
        log("병합 목록을 이름(숫자)순으로 정렬했습니다.");
      });

      el.btnMergeClear.addEventListener("click", () => {
        mergeFiles = [];
        renderMergeList();
        log("병합 목록을 비웠습니다.");
      });

      el.btnMergeStart.addEventListener("click", async () => {
        if (mergeFiles.length < 2 || !engineReady) return;
        el.btnMergeStart.disabled = true;
        el.mergeProgressWrap.style.display = "block";
        el.mergeProgressBar.max = mergeFiles.length;
        el.mergeProgressBar.value = 0;

        const t0 = performance.now();
        log(`PDF 병합 시작: 총 ${mergeFiles.length}개 파일`);

        try {
          const mergedPdf = await window.PDFLib.PDFDocument.create();
          let totalPages = 0;

          for (let i = 0; i < mergeFiles.length; i++) {
            const file = mergeFiles[i];
            el.mergeStatusText.textContent = `병합 중 (${i + 1}/${mergeFiles.length}): ${file.name}`;
            const buf = await file.arrayBuffer();
            const srcPdf = await window.PDFLib.PDFDocument.load(buf, { ignoreEncryption: true });
            const copiedPages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
            copiedPages.forEach(p => mergedPdf.addPage(p));
            totalPages += copiedPages.length;

            el.mergeProgressBar.value = i + 1;
            el.mergeSizeText.textContent = `누적 페이지: ${totalPages}쪽`;
            await new Promise(r => setTimeout(r, 0));
          }

          el.mergeStatusText.textContent = "최종 PDF 파일 생성 중...";
          const mergedBytes = await mergedPdf.save();
          const outBlob = new Blob([mergedBytes], { type: "application/pdf" });

          let outName = el.mergedFileName.value.trim() || "병합완료_문서.pdf";
          if (!outName.toLowerCase().endsWith(".pdf")) outName += ".pdf";

          const savedBy = await saveOutputBlob(outBlob, outName);
          const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
          el.mergeStatusText.textContent = `병합 완료 (${elapsed}초) - ${totalPages}쪽, ${formatBytes(outBlob.size)}`;
          log(`병합 완료 (${savedBy === "folder" ? "폴더 저장" : "다운로드"}): ${outName} (${totalPages}쪽, ${formatBytes(outBlob.size)}, ${elapsed}초)`);
        } catch (err) {
          el.mergeStatusText.textContent = "병합 오류: " + err.message;
          log("병합 중 오류: " + err.message);
        } finally {
          el.btnMergeStart.disabled = mergeFiles.length < 2;
        }
      });

      initEngine();
    })();
  