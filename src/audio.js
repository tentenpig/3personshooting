// 외부 사운드 파일 없이 WebAudio로 효과음 합성
let ac = null;
let master = null;
let noiseBuf = null;

export function unlockAudio() {
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ac = new AC();
    master = ac.createGain();
    master.gain.value = 0.35;
    master.connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 0.5, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ac.state === 'suspended') ac.resume();
}

function noise(dur, freq, vol, type = 'lowpass') {
  const t = ac.currentTime;
  const src = ac.createBufferSource();
  src.buffer = noiseBuf;
  const f = ac.createBiquadFilter();
  f.type = type; f.frequency.value = freq;
  const g = ac.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t); src.stop(t + dur);
}

function tone(freq, dur, vol, type = 'square', slideTo = null, delay = 0) {
  const t = ac.currentTime + delay;
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  const g = ac.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur);
}

export function playSfx(type, a) {
  if (!ac) return;
  switch (type) {
    case 'shot': noise(0.12, 2200, 0.5); tone(180, 0.08, 0.2, 'square', 60); break;
    case 'empty': tone(900, 0.03, 0.15, 'square'); break;
    case 'reload': tone(500, 0.05, 0.15, 'square', 300); tone(700, 0.05, 0.12, 'square', 400, 0.15); break;
    case 'reloaded': tone(1200, 0.06, 0.15, 'square', 900); break;
    case 'hit': noise(0.06, 900, 0.3); break;
    case 'spark': noise(0.04, 4000, 0.12, 'highpass'); break;
    case 'kill': tone(160, 0.25, 0.3, 'sawtooth', 50); noise(0.2, 500, 0.3); break;
    case 'hurt': tone(220, 0.2, 0.35, 'sawtooth', 90); break;
    case 'heal': tone(500, 0.1, 0.2, 'sine', 900); tone(900, 0.15, 0.2, 'sine', 1300, 0.1); break;
    case 'dash': noise(0.18, 1200, 0.2, 'bandpass'); break;
    case 'vault': tone(300, 0.2, 0.15, 'triangle', 600); noise(0.15, 800, 0.15); break;
    case 'wave': tone(440, 0.2, 0.2, 'triangle'); tone(660, 0.3, 0.2, 'triangle', null, 0.18); break;
    case 'shotgun': noise(0.25, 1400, 0.7); tone(120, 0.15, 0.3, 'square', 40); break;
    case 'explode': noise(0.6, 500, 0.9); tone(90, 0.5, 0.5, 'sawtooth', 30); break;
    case 'laser': tone(1800, 0.35, 0.25, 'sawtooth', 300); tone(900, 0.35, 0.2, 'square', 200); break;
    case 'spin': noise(0.3, 700, 0.35, 'bandpass'); tone(200, 0.3, 0.2, 'triangle', 500); break;
    case 'roll': noise(0.2, 600, 0.2, 'bandpass'); break;
    case 'item': tone(660, 0.08, 0.2, 'square'); tone(990, 0.08, 0.2, 'square', null, 0.08); tone(1320, 0.15, 0.2, 'square', null, 0.16); break;
    case 'dead': tone(300, 1.0, 0.4, 'sawtooth', 40); break;
    default: break;
  }
}
