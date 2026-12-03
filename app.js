/**
 * Touch-to-Text - Sistema Inteligente de Reconocimiento de Escritura Manuscrita (Edge Computing)
 * Instituto Universitario Politécnico Santiago Mariño - Puerto Ordaz (2026)
 */

// Inicializar iconos de Lucide
if (typeof lucide !== 'undefined') {
    lucide.createIcons();
}

// Registro de Service Worker para operatividad 100% Offline (RNF-PER-02)
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service Worker no registrado:', err);
    });
}

/* ============================================================================
   1. MÓDULO DE ACCESIBILIDAD MOTRIZ: FILTRO DE KALMAN 2D (RF-ACC-01)
   ============================================================================ */
class KalmanFilter2D {
    constructor(processNoise = 0.015, measurementNoise = 4.5) {
        this.Q = processNoise;     // Ruido del proceso (intención motriz real)
        this.R = measurementNoise; // Ruido de medición (temblores / espasmos)
        this.reset();
    }

    reset() {
        this.x = null;
        this.y = null;
        this.px = 1;
        this.py = 1;
    }

    filter(measX, measY) {
        if (this.x === null || this.y === null) {
            this.x = measX;
            this.y = measY;
            return { x: measX, y: measY };
        }

        // Fase de Predicción
        this.px += this.Q;
        this.py += this.Q;

        // Cálculo de Ganancia de Kalman
        const kx = this.px / (this.px + this.R);
        const ky = this.py / (this.py + this.R);

        // Fase de Corrección / Actualización
        this.x += kx * (measX - this.x);
        this.y += ky * (measY - this.y);
        this.px *= (1 - kx);
        this.py *= (1 - ky);

        return { x: this.x, y: this.y };
    }
}

/* ============================================================================
   2. MÓDULO DE SEGURIDAD Y PERSISTENCIA: INDEXEDDB + AES-256 (RNF-SEC-01)
   ============================================================================ */
const CryptoStorage = {
    dbName: 'TouchToTextEdgeDB',
    storeName: 'encryptedProfiles',
    db: null,

    async init() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(this.dbName, 1);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(this.storeName)) {
                    db.createObjectStore(this.storeName, { keyPath: 'userId' });
                }
            };
            req.onsuccess = (e) => {
                this.db = e.target.result;
                resolve();
            };
            req.onerror = (e) => reject(e);
        });
    },

    async deriveKey(password, salt) {
        const enc = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey(
            'raw',
            enc.encode(password),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    },

    async saveProfile(userId, password, dataObj) {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const key = await this.deriveKey(password, salt);
        const encoded = new TextEncoder().encode(JSON.stringify(dataObj));
        const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);

        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(this.storeName, 'readwrite');
            tx.objectStore(this.storeName).put({ userId, salt, iv, ciphertext });
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e);
        });
    },

    async loadProfile(userId, password) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(this.storeName, 'readonly');
            const req = tx.objectStore(this.storeName).get(userId);
            req.onsuccess = async () => {
                const record = req.result;
                if (!record) return resolve(null);
                try {
                    const key = await this.deriveKey(password, record.salt);
                    const decrypted = await crypto.subtle.decrypt(
                        { name: 'AES-GCM', iv: record.iv },
                        key,
                        record.ciphertext
                    );
                    resolve(JSON.parse(new TextDecoder().decode(decrypted)));
                } catch {
                    reject(new Error('Contraseña incorrecta o perfil corrupto'));
                }
            };
            req.onerror = () => reject(req.error);
        });
    }
};

/* ============================================================================
   3. ESTADO GLOBAL DE LA APLICACIÓN
   ============================================================================ */
const state = {
    strokes: [],
    currentStroke: null,
    isDrawing: false,
    kalman: new KalmanFilter2D(),
    autoConvertTimer: null,
    worker: null,
    currentLang: 'spa',
    user: { id: 'guest@local', password: 'guest-default-key', isGuest: true },
    dictionary: {
        manual: ['UNEG', 'Puerto Ordaz', 'Kalman', 'Parkinson'],
        learned: {}
    }
};

/* ============================================================================
   4. MOTOR DE IA LOCAL (TESSERACT WORKER EDGE)
   ============================================================================ */
async function initEdgeWorker(lang = 'spa') {
    const badgeText = document.getElementById('networkText');
    badgeText.textContent = `Cargando (${lang.toUpperCase()})...`;

    if (state.worker) {
        await state.worker.terminate();
    }

    state.worker = await Tesseract.createWorker(lang, 1, {
        cacheMethod: 'write' // Guarda el modelo entrenado en caché local
    });

    updateConnectionStatus();
}

function updateConnectionStatus() {
    const badge = document.getElementById('networkBadge');
    const dot = document.getElementById('networkDot');
    const text = document.getElementById('networkText');
    const langTag = state.currentLang.toUpperCase();

    if (navigator.onLine) {
        badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200';
        dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500';
        text.textContent = `Edge Online (${langTag})`;
    } else {
        badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200';
        dot.className = 'w-1.5 h-1.5 rounded-full bg-amber-500';
        text.textContent = `Modo Offline (${langTag})`;
    }
}

window.addEventListener('online', updateConnectionStatus);
window.addEventListener('offline', updateConnectionStatus);

/* ============================================================================
   5. CONTROLADOR DEL LIENZO (CANVAS) Y ESTABILIZACIÓN EN TIEMPO REAL
   ============================================================================ */
const canvas = document.getElementById('inkCanvas');
const ctx = canvas.getContext('2d');
const canvasWrapper = document.getElementById('canvasWrapper');

function resizeCanvas() {
    const rect = canvasWrapper.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redrawAllStrokes();
}

function getProcessedCoords(e) {
    const rect = canvas.getBoundingClientRect();
    let rawX = e.clientX - rect.left;
    let rawY = e.clientY - rect.top;

    // Simulación de temblor esencial (RNF-CAL-02)
    if (document.getElementById('tremorSimToggle').checked) {
        rawX += (Math.random() - 0.5) * 18;
        rawY += (Math.random() - 0.5) * 18;
    }

    // Estabilización mediante Filtro de Kalman (RF-ACC-01)
    if (document.getElementById('kalmanToggle').checked) {
        return state.kalman.filter(rawX, rawY);
    }
    return { x: rawX, y: rawY };
}

function triggerHaptic(pattern = 15) {
    if (document.getElementById('hapticToggle').checked && 'vibrate' in navigator) {
        navigator.vibrate(pattern);
    }
}

canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    clearTimeout(state.autoConvertTimer);
    canvas.setPointerCapture(e.pointerId);

    state.kalman.reset();
    state.isDrawing = true;
    triggerHaptic(10);

    const pt = getProcessedCoords(e);
    state.currentStroke = { color: '#0F172A', width: 4, points: [pt] };
    redrawAllStrokes();
});

canvas.addEventListener('pointermove', (e) => {
    if (!state.isDrawing || !state.currentStroke) return;
    e.preventDefault();
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) {
        state.currentStroke.points.push(getProcessedCoords(ev));
    }
    redrawAllStrokes();
});

function finishStroke(e) {
    if (!state.isDrawing) return;
    if (e && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
    }
    state.isDrawing = false;
    if (state.currentStroke && state.currentStroke.points.length > 0) {
        state.strokes.push(state.currentStroke);
    }
    state.currentStroke = null;
    redrawAllStrokes();

    // RF-01: Reconocimiento automático al finalizar el trazo
    clearTimeout(state.autoConvertTimer);
    state.autoConvertTimer = setTimeout(() => {
        convertInkToText(true);
    }, 650);
}

canvas.addEventListener('pointerup', finishStroke);
canvas.addEventListener('pointercancel', finishStroke);

function renderStroke(targetCtx, stroke) {
    const pts = stroke.points;
    if (!pts || pts.length === 0) return;

    targetCtx.save();
    targetCtx.strokeStyle = stroke.color;
    targetCtx.fillStyle = stroke.color;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';

    if (pts.length === 1) {
        targetCtx.beginPath();
        targetCtx.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.restore();
        return;
    }

    targetCtx.lineWidth = stroke.width;
    targetCtx.beginPath();
    targetCtx.moveTo(pts[0].x, pts[0].y);

    for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i].x + pts[i + 1].x) / 2;
        const midY = (pts[i].y + pts[i + 1].y) / 2;
        targetCtx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }

    const last = pts[pts.length - 1];
    targetCtx.lineTo(last.x, last.y);
    targetCtx.stroke();
    targetCtx.restore();
}

function redrawAllStrokes() {
    const rect = canvasWrapper.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);

    for (const s of state.strokes) renderStroke(ctx, s);
    if (state.currentStroke) renderStroke(ctx, state.currentStroke);

    const hasStrokes = state.strokes.length > 0;
    document.getElementById('canvasPlaceholder').style.opacity = (hasStrokes || state.isDrawing) ? '0' : '1';
    document.getElementById('undoBtn').disabled = !hasStrokes;
    document.getElementById('clearCanvasBtn').disabled = !hasStrokes;
    document.getElementById('strokeCountDisplay').textContent = state.strokes.length;

    const ramStatus = document.getElementById('ramStatusText');
    if (hasStrokes) {
        ramStatus.textContent = `Activa (${state.strokes.length} trazos en buffer temporal)`;
        ramStatus.className = 'text-amber-600 font-medium';
    } else {
        ramStatus.textContent = 'Limpia (0 coordenadas retenidas)';
        ramStatus.className = 'text-emerald-700 font-medium';
    }
}

/* ============================================================================
   6. PROCESAMIENTO OCR, DICCIONARIO PREDICTIVO Y PURGA DE RAM (RNF-SEC-01)
   ============================================================================ */
function getPreparedOCRCanvas() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const stroke of state.strokes) {
        for (const pt of stroke.points) {
            if (pt.x < minX) minX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y > maxY) maxY = pt.y;
        }
    }

    const pad = 32;
    const cropX = Math.max(0, minX - pad);
    const cropY = Math.max(0, minY - pad);
    const cropW = Math.max(40, (maxX - minX) + pad * 2);
    const cropH = Math.max(40, (maxY - minY) + pad * 2);

    const scale = 2;
    const offCanvas = document.createElement('canvas');
    offCanvas.width = Math.ceil(cropW * scale);
    offCanvas.height = Math.ceil(cropH * scale);

    const offCtx = offCanvas.getContext('2d');
    offCtx.fillStyle = '#FFFFFF';
    offCtx.fillRect(0, 0, offCanvas.width, offCanvas.height);
    offCtx.save();
    offCtx.scale(scale, scale);
    offCtx.translate(-cropX, -cropY);

    for (const stroke of state.strokes) {
        renderStroke(offCtx, { ...stroke, color: '#000000', width: 5 });
    }
    offCtx.restore();
    return offCanvas;
}

function levenshtein(a, b) {
    const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            matrix[i][j] = Math.min(
                matrix[i - 1][j] + 1,
                matrix[i][j - 1] + 1,
                matrix[i - 1][j - 1] + cost
            );
        }
    }
    return matrix[a.length][b.length];
}

function findDictionaryMatch(word) {
    if (!word || word.length < 3) return null;
    const clean = word.toLowerCase();
    const candidates = [
        ...state.dictionary.manual,
        ...Object.entries(state.dictionary.learned)
            .filter(([, count]) => count >= 2)
            .map(([w]) => w)
    ];

    for (const cand of candidates) {
        if (cand.toLowerCase() === clean) return null;
        if (levenshtein(clean, cand.toLowerCase()) <= 2) return cand;
    }
    return null;
}

async function convertInkToText(autoPurge = true) {
    if (state.strokes.length === 0 || !state.worker) return;

    const loading = document.getElementById('loadingIndicator');
    loading.classList.remove('hidden');
    loading.classList.add('flex');

    const t0 = performance.now();
    try {
        const ocrCanvas = getPreparedOCRCanvas();
        const { data } = await state.worker.recognize(ocrCanvas);
        const latency = Math.round(performance.now() - t0);

        document.getElementById('kpiLatency').textContent = `${latency} ms`;
        const badge = document.getElementById('latencyBadge');
        badge.textContent = `${latency} ms`;
        badge.classList.remove('hidden');

        const recognized = (data?.text || '').replace(/\s+/g, ' ').trim();

        if (recognized) {
            const output = document.getElementById('recognizedTextOutput');
            output.value = output.value ? `${output.value} ${recognized}` : recognized;

            const lastWord = recognized.split(' ').pop();
            const suggestion = findDictionaryMatch(lastWord);
            const sugBar = document.getElementById('suggestionBar');

            if (suggestion) {
                document.getElementById('applySuggestionBtn').textContent = suggestion;
                sugBar.classList.remove('hidden');
                sugBar.classList.add('flex');
            } else {
                sugBar.classList.add('hidden');
            }

            triggerHaptic([20, 30, 20]);
            if (document.getElementById('ttsToggle').checked) {
                speakText(recognized);
            }
        }
    } catch {
        showToast('Error en el motor de reconocimiento Edge.', 'error');
    } finally {
        loading.classList.add('hidden');
        loading.classList.remove('flex');

        // RNF-SEC-01: Eliminación inmediata de coordenadas biométricas de la RAM
        if (autoPurge) {
            state.strokes = [];
            state.currentStroke = null;
            redrawAllStrokes();
        }
    }
}

/* ============================================================================
   7. TTS, DICCIONARIO Y AUTENTICACIÓN DE PERFIL
   ============================================================================ */
function speakText(text) {
    if (!('speechSynthesis' in window) || !text.trim()) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = state.currentLang === 'spa' ? 'es-ES' : 'en-US';
    window.speechSynthesis.speak(utter);
}

function renderDictionaryUI() {
    const list = document.getElementById('dictionaryList');
    list.innerHTML = '';

    state.dictionary.manual.forEach((word) => {
        const tag = document.createElement('span');
        tag.className = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200';
        tag.innerHTML = `${word} <button type="button" class="hover:text-rose-600 font-bold cursor-pointer">&times;</button>`;
        tag.querySelector('button').onclick = async () => {
            state.dictionary.manual = state.dictionary.manual.filter((w) => w !== word);
            await persistUserDictionary();
            renderDictionaryUI();
        };
        list.appendChild(tag);
    });

    Object.entries(state.dictionary.learned).forEach(([word, count]) => {
        if (count >= 2) {
            const tag = document.createElement('span');
            tag.className = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200';
            tag.textContent = `${word} (Aprendida)`;
            list.appendChild(tag);
        }
    });
}

async function persistUserDictionary() {
    await CryptoStorage.saveProfile(state.user.id, state.user.password, state.dictionary);
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    const styles = {
        success: 'bg-emerald-900 text-white border-emerald-700',
        error: 'bg-rose-900 text-white border-rose-700',
        info: 'bg-slate-900 text-white border-slate-700'
    };
    toast.className = `pointer-events-auto px-4 py-2.5 rounded-xl border shadow-md text-xs font-medium transition-all duration-300 ${styles[type] || styles.info}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 2800);
}

// Eventos de UI
document.getElementById('addWordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('newDictWordInput');
    const word = input.value.trim();
    if (word && !state.dictionary.manual.includes(word)) {
        state.dictionary.manual.push(word);
        await persistUserDictionary();
        renderDictionaryUI();
        showToast(`"${word}" cifrada en diccionario local`, 'success');
    }
    input.value = '';
});

document.getElementById('learnCorrectionBtn').addEventListener('click', async () => {
    const text = document.getElementById('recognizedTextOutput').value.trim();
    if (!text) return;
    const correctedWord = text.split(/\s+/).pop();
    state.dictionary.learned[correctedWord] = (state.dictionary.learned[correctedWord] || 0) + 1;
    const count = state.dictionary.learned[correctedWord];

    await persistUserDictionary();
    renderDictionaryUI();

    if (count >= 2) {
        showToast(`Aprendizaje completado: "${correctedWord}" se sugerirá automáticamente.`, 'success');
    } else {
        showToast(`Corrección registrada (${count}/2 para memorizar "${correctedWord}").`, 'info');
    }
});

document.getElementById('applySuggestionBtn').addEventListener('click', (e) => {
    const sug = e.target.textContent;
    const output = document.getElementById('recognizedTextOutput');
    const words = output.value.trim().split(/\s+/);
    words[words.length - 1] = sug;
    output.value = words.join(' ') + ' ';
    document.getElementById('suggestionBar').classList.add('hidden');
    triggerHaptic(15);
});

document.getElementById('userSessionBtn').addEventListener('click', () => {
    if (!state.user.isGuest) {
        state.user = { id: 'guest@local', password: 'guest-default-key', isGuest: true };
        state.strokes = [];
        document.getElementById('recognizedTextOutput').value = '';
        document.getElementById('userSessionLabel').textContent = 'Invitado';
        redrawAllStrokes();
        showToast('Sesión cerrada y pantalla limpiada.', 'info');
    } else {
        document.getElementById('authModal').classList.remove('hidden');
    }
});

document.getElementById('closeAuthModalBtn').addEventListener('click', () => {
    document.getElementById('authModal').classList.add('hidden');
});

document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('authEmail').value.trim().toLowerCase();
    const password = document.getElementById('authPassword').value;

    try {
        const existing = await CryptoStorage.loadProfile(email, password);
        state.user = { id: email, password, isGuest: false };

        if (existing) {
            state.dictionary = existing;
            showToast(`Perfil descifrado: ${email}`, 'success');
        } else {
            state.dictionary = { manual: [], learned: {} };
            await persistUserDictionary();
            showToast(`Nuevo perfil cifrado AES-256 creado`, 'success');
        }

        document.getElementById('userSessionLabel').textContent = email.split('@')[0];
        document.getElementById('authModal').classList.add('hidden');
        renderDictionaryUI();
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('langSelector').addEventListener('change', async (e) => {
    state.currentLang = e.target.value;
    await initEdgeWorker(state.currentLang);
    showToast(`Idioma cambiado a ${state.currentLang.toUpperCase()}`, 'info');
});

document.getElementById('undoBtn').addEventListener('click', () => {
    state.strokes.pop();
    redrawAllStrokes();
});

document.getElementById('clearCanvasBtn').addEventListener('click', () => {
    state.strokes = [];
    redrawAllStrokes();
});

document.getElementById('convertBtn').addEventListener('click', () => convertInkToText(true));
document.getElementById('speakNowBtn').addEventListener('click', () => speakText(document.getElementById('recognizedTextOutput').value));
document.getElementById('copyTextBtn').addEventListener('click', () => {
    navigator.clipboard.writeText(document.getElementById('recognizedTextOutput').value);
    showToast('Texto copiado al portapapeles', 'success');
});

// 1. Eventos inmediatos de interfaz (no dependen de red ni de carga de IA)
document.getElementById('acceptConsentBtn').addEventListener('click', () => {
    document.getElementById('consentModal').classList.add('hidden');
});

document.getElementById('closeAuthModalBtn').addEventListener('click', () => {
    document.getElementById('authModal').classList.add('hidden');
});

// 2. Arranque seguro y tolerante a fallos sin conexión
window.addEventListener('resize', resizeCanvas);
window.addEventListener('load', async () => {
    resizeCanvas();
    if (typeof lucide !== 'undefined') {
        lucide.createIcons();
    }
    try {
        await CryptoStorage.init();
        const guestData = await CryptoStorage.loadProfile(state.user.id, state.user.password).catch(() => null);
        if (guestData) state.dictionary = guestData;
        renderDictionaryUI();
    } catch (err) {
        console.warn('Error inicializando almacenamiento local:', err);
    }

    try {
        await initEdgeWorker('spa');
    } catch (err) {
        const text = document.getElementById('networkText');
        if (text) text.textContent = 'Offline (Requiere 1ra carga)';
        showToast('Conecte internet una primera vez para guardar el modelo IA en caché.', 'error');
    }
});