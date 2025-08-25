// app.js — BB84 visualization + two-way chat (PARTICIPANT-1 / PARTICIPANT-2)
// Save as app.js in same folder as index.html and style.css

// ---------- Helpers ----------
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(res => setTimeout(res, ms));
const rand = () => Math.random();
const rngBits = (n) => Uint8Array.from({length:n},()=> (rand()<0.5?0:1) );
const clamp = (v,a,b)=> Math.max(a,Math.min(b,v));

function bitsToHex(bitsArr){
  // pack into bytes (MSB first per byte)
  const L = Math.ceil(bitsArr.length/8);
  const bytes = new Uint8Array(L);
  for(let i=0;i<bitsArr.length;i++){
    if(bitsArr[i]) bytes[i>>3] |= (1 << (7 - (i & 7)));
  }
  return Array.from(bytes).map(x=>x.toString(16).padStart(2,'0')).join('');
}
function bitsToBytes(bitsArr){
  const L = Math.ceil(bitsArr.length/8);
  const bytes = new Uint8Array(L);
  for(let i=0;i<bitsArr.length;i++){
    if(bitsArr[i]) bytes[i>>3] |= (1 << (7 - (i & 7)));
  }
  return bytes;
}
function xorBytes(a,b){
  const out = new Uint8Array(a.length);
  for(let i=0;i<a.length;i++) out[i] = a[i] ^ b[i % b.length];
  return out;
}
function utf8Encode(s){ return new TextEncoder().encode(s); }
function utf8Decode(u8){ try { return new TextDecoder().decode(u8); } catch(e){ return ""; } }

// ---------- UI refs ----------
const nBitsInput = $('nBits');
const pSpyInput = $('pSpy');
const pSpyVal = $('pSpyVal');
const pNoiseInput = $('pNoise');
const sampleFracInput = $('sampleFrac');
const qberThrInput = $('qberThr');
const delayInput = $('delay');

const startBtn = $('startBtn');
const ffBtn = $('ffBtn');
const resetBtn = $('resetBtn');

const keyLog = $('keyLog');
const qubitGrid = $('qubitGrid');
const siftLenSpan = $('siftLen');
const sampleLenSpan = $('sampleLen');
const qberDisplay = $('qberDisplay');
const statusDisplay = $('statusDisplay');
const finalKeyBitsSpan = $('finalKeyBits');

const p1Msgs = $('p1Msgs');
const p2Msgs = $('p2Msgs');
const p1Input = $('p1Input');
const p2Input = $('p2Input');
const p1Send = $('p1Send');
const p2Send = $('p2Send');
const keyLenSpan = $('keyLen');
const lastCipherSpan = $('lastCipher');

pSpyVal.textContent = pSpyInput.value;

// controls
pSpyInput.addEventListener('input', ()=> pSpyVal.textContent = pSpyInput.value);

// state
let sessionKeyBits = null; // Uint8Array of final key bits
let sessionKeyBytes = null; // Uint8Array packed bytes from bits
let sessionActive = false;
let fastForward = false;

// reset UI
function resetAll(){
  keyLog.textContent = "";
  qubitGrid.innerHTML = "";
  siftLenSpan.textContent = '—';
  sampleLenSpan.textContent = '—';
  qberDisplay.textContent = '—';
  statusDisplay.textContent = 'Idle';
  finalKeyBitsSpan.textContent = '—';
  keyLenSpan.textContent = '0';
  lastCipherSpan.textContent = '—';
  p1Msgs.innerHTML = ''; p2Msgs.innerHTML = '';
  p1Input.value=''; p2Input.value='';
  p1Input.disabled = p2Input.disabled = true;
  p1Send.disabled = p2Send.disabled = true;
  sessionKeyBits = null; sessionKeyBytes = null; sessionActive = false;
}
resetAll();

// ---------- Logging helper ----------
function logKey(msg, cls){
  const line = document.createElement('div');
  line.innerHTML = msg;
  if(cls) line.classList.add(cls);
  keyLog.appendChild(line);
  keyLog.scrollTop = keyLog.scrollHeight;
}

// ---------- Build grid (columns headers + rows) ----------
function buildGrid(n){
  qubitGrid.innerHTML = '';
  // headers
  const hd1 = document.createElement('div'); hd1.className='col-header'; hd1.textContent='PARTICIPANT-1 (prepare)';
  const hd2 = document.createElement('div'); hd2.className='col-header'; hd2.textContent='Spy (action)';
  const hd3 = document.createElement('div'); hd3.className='col-header'; hd3.textContent='PARTICIPANT-2 (measure)';
  qubitGrid.appendChild(hd1); qubitGrid.appendChild(hd2); qubitGrid.appendChild(hd3);

  // rows
  for(let i=0;i<n;i++){
    const r1 = document.createElement('div'); r1.className='qubit-row';
    const b1 = document.createElement('div'); b1.className='box'; b1.innerHTML = `<div class="small">#${i}</div><div class="val">—</div>`;
    const b2 = document.createElement('div'); b2.className='box'; b2.innerHTML = `<div class="small">—</div><div class="val">—</div>`;
    const b3 = document.createElement('div'); b3.className='box'; b3.innerHTML = `<div class="small">—</div><div class="val">—</div>`;
    r1.appendChild(b1); r1.appendChild(b2); r1.appendChild(b3);
    qubitGrid.appendChild(r1);
  }
}

// ---------- Core: step-by-step BB84 run ----------
async function runBB84(){
  resetAll();
  const n = clamp(parseInt(nBitsInput.value)||24, 8, 200);
  const p_spy = clamp(parseFloat(pSpyInput.value)||0, 0, 1);
  const p_noise = clamp(parseFloat(pNoiseInput.value)||0, 0, 0.5);
  const sample_fraction = clamp(parseFloat(sampleFracInput.value)||0.25, 0.05, 0.9);
  const qber_thr = clamp(parseFloat(qberThrInput.value)||0.11, 0.01, 0.5);
  const stepDelay = Math.max(20, parseInt(delayInput.value)||300);

  buildGrid(n);
  logKey(`<b>Starting BB84:</b> n=${n}, p_spy=${p_spy}, p_noise=${p_noise}, sample_frac=${sample_fraction}, qber_thr=${qber_thr}`);

  // arrays
  const p1_bits = rngBits(n);
  const p1_bases = rngBits(n); // 0=Z,1=X
  const prepared_bits = new Uint8Array(p1_bits);
  const prepared_bases = new Uint8Array(p1_bases);

  // spy plan: which qubits intercepted, spy bases
  const spy_mask = new Uint8Array(n);
  const spy_bases = new Uint8Array(n);
  for(let i=0;i<n;i++){
    if(rand() < p_spy){ spy_mask[i] = 1; spy_bases[i] = (rand() < 0.5 ? 0 : 1); }
  }

  const p2_bases = rngBits(n);
  const p2_bits = new Uint8Array(n);

  // step through each qubit visually
  for(let i=0;i<n;i++){
    // fast-forward immediate if chosen
    const d = fastForward ? 6 : stepDelay;

    // 1) Show PARTICIPANT-1 prepare
    const row = qubitGrid.children[3 + i]; // headers occupy first 3 nodes
    const box1 = row.children[0].querySelector('.val');
    const box2 = row.children[1].querySelector('.val');
    const box3 = row.children[2].querySelector('.val');

    // show P1 bit & basis
    const b = p1_bits[i];
    const basisSymbol = p1_bases[i] === 0 ? 'Z' : 'X';
    box1.innerHTML = `<div class="small">bit:${b}</div><div class="small">basis:${basisSymbol}</div>`;
    logKey(`Qubit ${i}: PARTICIPANT-1 prepared bit=<b>${b}</b> in basis <b>${basisSymbol}</b>`);
    await sleep(d);

    // 2) Spy intercept/resend?
    if(spy_mask[i]){
      // spy measures
      const spy_basis = spy_bases[i];
      let spy_meas;
      if(spy_basis === prepared_bases[i]) spy_meas = prepared_bits[i];
      else spy_meas = (rand() < 0.5 ? 0 : 1);

      // spy resends state encoded using spy_meas/spybasis
      prepared_bits[i] = spy_meas;
      prepared_bases[i] = spy_basis;

      box2.innerHTML = `<div class="small">Intercepted</div><div class="small">meas:${spy_meas} basis:${spy_basis===0?'Z':'X'}</div>`;
      logKey(`→ Spy intercepted qubit ${i}: measured <b>${spy_meas}</b> in basis <b>${spy_basis===0?'Z':'X'}</b>, resent accordingly.`, 'highlight-bad');
    } else {
      box2.innerHTML = `<div class="small">No intercept</div>`;
      logKey(`→ Spy did NOT intercept qubit ${i}.`);
    }
    await sleep(d);

    // 3) PARTICIPANT-2 measures with its random basis
    const pb = p2_bases[i];
    const pbSymbol = pb===0 ? 'Z' : 'X';
    let meas;
    if(pb === prepared_bases[i]) meas = prepared_bits[i];
    else meas = (rand() < 0.5 ? 0 : 1);

    // channel noise flips with p_noise
    if(rand() < p_noise){ meas ^= 1; logKey(`(channel noise flipped qubit ${i} measurement)`, 'highlight-bad'); }

    p2_bits[i] = meas;
    box3.innerHTML = `<div class="small">meas:${meas}</div><div class="small">basis:${pbSymbol}</div>`;
    logKey(`PARTICIPANT-2 measured qubit ${i}: got <b>${meas}</b> using basis <b>${pbSymbol}</b>`);
    await sleep(d);
  }

  // SIFTING
  logKey('<b>--- Sifting ---</b>');
  const siftIdx = [];
  for(let i=0;i<n;i++){
    if(p1_bases[i] === p2_bases[i]) siftIdx.push(i);
  }

  siftLenSpan.textContent = siftIdx.length;
  logKey(`Sifted indices (${siftIdx.length}): ${siftIdx.join(', ') || 'none'}`);

  // highlight sifted rows
  for(const i of siftIdx){
    const row = qubitGrid.children[3 + i];
    row.classList.add('highlight-ok');
    await sleep(fastForward ? 2 : 20);
  }

  // gather sifted keys
  const A_sift = []; const B_sift = [];
  for(const idx of siftIdx){ A_sift.push(p1_bits[idx]); B_sift.push(p2_bits[idx]); }

  // Sampling for QBER estimate
  const sample_len = Math.max(1, Math.floor(sample_fraction * A_sift.length));
  sampleLenSpan.textContent = sample_len;
  const sampleIdx = [];
  // pick random sample indexes relative to sift arrays
  while(sampleIdx.length < sample_len && sampleIdx.length < A_sift.length){
    const r = Math.floor(rand() * A_sift.length);
    if(!sampleIdx.includes(r)) sampleIdx.push(r);
  }
  logKey(`Sampling ${sample_len} bits to estimate QBER: indices (in sifted key) [${sampleIdx.join(', ')}]`);

  // show sample comparisons
  let mismatches = 0;
  for(const relIdx of sampleIdx){
    const a = A_sift[relIdx], b = B_sift[relIdx];
    const globalIdx = siftIdx[relIdx];
    const row = qubitGrid.children[3 + globalIdx];
    // visually mark sample rows and mismatch
    if(a !== b){
      row.classList.add('highlight-bad');
      mismatches++;
      logKey(`Sample mismatch at sift-pos ${relIdx} (global ${globalIdx}): A=${a} B=${b}`, 'highlight-bad');
    } else {
      row.classList.add('highlight-ok');
      logKey(`Sample match at sift-pos ${relIdx} (global ${globalIdx}): A=${a} B=${b}`, 'highlight-ok');
    }
    await sleep(fastForward ? 6 : stepDelay/2);
  }

  const qber = (mismatches / sample_len);
  qberDisplay.textContent = (qber*100).toFixed(2) + '%';
  logKey(`<b>Estimated QBER:</b> ${(qber*100).toFixed(2)}% (mismatches ${mismatches}/${sample_len})`);

  // prepare final key by removing sampled indices
  const keepMask = new Array(A_sift.length).fill(true);
  for(const r of sampleIdx) keepMask[r] = false;
  const finalA = []; const finalB = [];
  for(let i=0;i<A_sift.length;i++) if(keepMask[i]){ finalA.push(A_sift[i]); finalB.push(B_sift[i]); }

  finalKeyBitsSpan.textContent = finalA.join('');
  keyLenSpan.textContent = finalA.length;

  // Decide abort
  if(qber > qber_thr){
    logKey('<b>⚠️ QBER above threshold — Spy detected. Session aborted.</b>', 'highlight-bad');
    statusDisplay.textContent = 'ABORTED (Spy detected)';
    sessionActive = false;
    p1Input.disabled = p2Input.disabled = true;
    p1Send.disabled = p2Send.disabled = true;
    // style final bits as aborted
    finalKeyBitsSpan.classList.add('highlight-bad');
    return;
  } else {
    logKey('<b>✅ QBER below threshold — session key accepted.</b>', 'highlight-ok');
    statusDisplay.textContent = 'SECURE — Key accepted';
    sessionActive = true;
    p1Input.disabled = p2Input.disabled = false;
    p1Send.disabled = p2Send.disabled = false;
    finalKeyBitsSpan.classList.add('highlight-ok');
    // set session key bits and bytes
    sessionKeyBits = Uint8Array.from(finalA);
    sessionKeyBytes = bitsToBytes(sessionKeyBits);
  }

  // show compact key hex
  logKey(`<b>Final key (hex):</b> ${bitsToHex(finalA)}`);
}

// ---------- Chat send/receive ----------
function displayMsg(el, txt, whom){
  const div = document.createElement('div');
  div.className = 'msg ' + (whom==='me'?'me':'peer');
  div.textContent = txt;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

// create keystream for message bytes by repeating sessionKeyBytes
function keystreamFor(len){
  if(!sessionKeyBytes || sessionKeyBytes.length === 0) return new Uint8Array(len).fill(0);
  const ks = new Uint8Array(len);
  for(let i=0;i<len;i++) ks[i] = sessionKeyBytes[i % sessionKeyBytes.length];
  return ks;
}

function sendFrom(participant){
  if(!sessionActive || !sessionKeyBytes){ alert('No active secure session — run key generation first'); return; }
  const input = (participant===1) ? p1Input : p2Input;
  const msg = input.value.trim();
  if(!msg) return;
  const plain = utf8Encode(msg);
  const ks = keystreamFor(plain.length);
  const cipher = xorBytes(plain, ks);
  const cipherHex = Array.from(cipher).map(b=>b.toString(16).padStart(2,'0')).join('');
  lastCipherSpan.textContent = cipherHex.slice(0,80) + (cipherHex.length>80? '…' : '');
  // display in sender
  if(participant===1){
    displayMsg(p1Msgs, `You: ${msg}`, 'me');
    // receiver decodes
    const recovered = xorBytes(cipher, ks);
    const recMsg = utf8Decode(recovered);
    displayMsg(p2Msgs, `PARTICIPANT-1: ${recMsg}`, 'peer');
  } else {
    displayMsg(p2Msgs, `You: ${msg}`, 'me');
    const recovered = xorBytes(cipher, ks);
    const recMsg = utf8Decode(recovered);
    displayMsg(p1Msgs, `PARTICIPANT-2: ${recMsg}`, 'peer');
  }
  input.value = '';
}

p1Send.addEventListener('click', ()=> sendFrom(1));
p2Send.addEventListener('click', ()=> sendFrom(2));
p1Input.addEventListener('keydown', e=> { if(e.key==='Enter') sendFrom(1); });
p2Input.addEventListener('keydown', e=> { if(e.key==='Enter') sendFrom(2); });

// ---------- control behavior ----------
startBtn.addEventListener('click', async ()=>{
  startBtn.disabled = true;
  resetBtn.disabled = true;
  ffBtn.disabled = false;
  fastForward = false;
  await runBB84();
  startBtn.disabled = false;
  resetBtn.disabled = false;
});

ffBtn.addEventListener('click', ()=>{
  // toggle fast-forward (skip most delays)
  fastForward = !fastForward;
  ffBtn.textContent = fastForward ? 'Normal Speed' : 'Fast-Forward';
});

resetBtn.addEventListener('click', ()=> {
  resetAll();
});

// initialize UI
resetAll();
