'use strict';
// =====================================================================
// HangOff: 接続・モード切り替え・角度調整モード
// UUID は HangOff.ino と同じにすること
// =====================================================================

// 画面の版。ファイルを変えたら上げる (sw.js の CACHE も合わせて上げる)
const APP_VERSION = '2.12';

const uuid = n => `a7c3${n}-5b1e-4d6a-9f2e-3c8b1d0e7a51`;
const SERVICE = uuid('0000');

// 入力欄と BLE キャラクタリスティックの対応
//   kind: range (スライダー) / check (チェックボックス) / choice (ボタンで1つ選ぶ)
//   optional: 古いファームウェアには無い項目 (無ければ欄を隠す)
const AXIS_NAMES = ['X', 'Y', 'Z'];
const SOURCE_NAMES = ['アプリ', '受信機', 'ボリューム'];
const SOURCE = { app: 0, pwm: 1, pot: 2 };
const usFmt = v => `${v.toFixed(0)} µs`;
const ratioFmt = v => `× ${v.toFixed(2)}`;
const PARAMS = [
  { id: 'axis',     uuid: uuid('0007'), kind: 'choice', optional: true, fmt: i => AXIS_NAMES[i] ? `${AXIS_NAMES[i]} 軸` : '-' },
  { id: 'source',   uuid: uuid('0008'), kind: 'choice', optional: true, fmt: i => SOURCE_NAMES[i] || '-' },
  { id: 'ratio',    uuid: uuid('0001'), kind: 'range', fmt: ratioFmt },
  { id: 'pwmRatioLow',  uuid: uuid('0009'), kind: 'range', optional: true, fmt: ratioFmt },
  { id: 'pwmRatioHigh', uuid: uuid('000a'), kind: 'range', optional: true, fmt: ratioFmt },
  { id: 'pwmLow',   uuid: uuid('000b'), kind: 'range', optional: true, fmt: usFmt },
  { id: 'pwmHigh',  uuid: uuid('000c'), kind: 'range', optional: true, fmt: usFmt },
  { id: 'potRatioLow',  uuid: uuid('000d'), kind: 'range', optional: true, fmt: ratioFmt },
  { id: 'potRatioHigh', uuid: uuid('000e'), kind: 'range', optional: true, fmt: ratioFmt },
  { id: 'limit',    uuid: uuid('0002'), kind: 'range', fmt: v => `${v.toFixed(0)}°` },
  { id: 'trim',     uuid: uuid('0003'), kind: 'range', fmt: v => `${v >= 0 ? '+' : ''}${v.toFixed(0)} µs` },
  { id: 'deadband', uuid: uuid('0004'), kind: 'range', fmt: v => `${v.toFixed(1)}°` },
  { id: 'alpha',    uuid: uuid('0005'), kind: 'range', fmt: v => v.toFixed(3) },
  { id: 'reverse',  uuid: uuid('0006'), kind: 'check' },
];
const STATUS_UUID  = uuid('0010');
const POT_UUID     = uuid('0011');   // ボリュームの位置 0～1 (本体 v2.9 以降)
const COMMAND_UUID = uuid('0020');
const RESULT_UUID  = uuid('0021');
// ブラックボックス (古いファームウェアには無い)
const LOG_CTRL_UUID   = uuid('0030');
const LOG_STATUS_UUID = uuid('0031');
const LOG_DATA_UUID   = uuid('0032');
const CMD = { save: 1, level: 2, defaults: 3, reference: 4, info: 5 };
const DEBUG_UUID = uuid('0041');   // デバッグモニター (古いファームウェアには無い)
const LOG_ENABLE_UUID = uuid('0012');   // ブラックボックスの ON / OFF (HOFF01 の本体だけ)
const LED_TILT_OFF_UUID = uuid('0013');  // 傾きの LED 表示を止める 1 / 表示する 0 (HOFF01 の本体だけ)
const RESULT = { saveOk: 1, saveFail: 2, refMoved: 3 };

const $ = id => document.getElementById(id);
$('appVer').textContent = `アプリ v${APP_VERSION}`;
const VERSION_UUID = uuid('0040');   // 本体のプログラムの版 (古いファームウェアには無い)

// 本体のプログラムの版をタイトル横に出す (切断後も最後に読んだ版を出したままにする)
let boardFw = null;   // 本体の版 ('2.8' など)。版を送らない古い本体は '2.3' とみなす
async function readFirmwareVersion(service) {
  const ch = await getOptional(service, VERSION_UUID);
  let ver = null;
  if (ch) {
    try { ver = new TextDecoder().decode(await ch.readValue()).replace(/\0+$/, ''); } catch {}
  }
  boardFw = ver || '2.3';
  $('fwVer').textContent = ver ? `本体 ${fwLabel(ver)}` : '本体 v2.3以前';
  $('fwVer').hidden = false;
  updateFwUI();
}

// HOFF01 (専用基板、ESP32-H2) の本体は版の頭に H が付く ('H1.0' など)。XIAO 版とは書き込み方もファイルも違う
const isHoff = () => !!boardFw && /^H/i.test(boardFw);
const fwLabel = v => /^H/i.test(v) ? `HOFF01 v${v.slice(1)}` : `v${v}`;

// ---- 本体のアップデート ----
// web/firmware/latest.json に最新の版とファイル名がある (tools/build-firmware.ps1 が作る)
let latestFw = null;

// 版の番号を比べる (a が新しければ正)
function compareVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

async function loadLatestFirmware() {
  try {
    const r = await fetch('firmware/latest.json', { cache: 'no-store' });
    if (r.ok) latestFw = await r.json();
  } catch {}
  updateFwUI();
}

function updateFwUI() {
  const dl = $('upDownload');
  $('upBoard').textContent = boardFw ? (boardFw === '2.3' ? 'v2.3以前' : fwLabel(boardFw)) : '未接続';
  // HOFF01 は XIAO 用のファイル (.uf2) を使わない。書き込み方の説明を入れ替える
  const hoff = isHoff();
  $('upXiao').hidden = $('upXiaoSteps').hidden = hoff;
  $('upHoff').hidden = !hoff;
  $('upBoardH').textContent = $('upBoard').textContent;
  if (latestFw) {
    $('upLatest').textContent = `v${latestFw.version}`;
    dl.href = `firmware/${latestFw.file}`;
    dl.setAttribute('download', latestFw.file);
    dl.textContent = `ダウンロード（${latestFw.file}）`;
    dl.removeAttribute('aria-disabled');
  } else {
    $('upLatest').textContent = '-';
    dl.removeAttribute('href');
    dl.setAttribute('aria-disabled', 'true');
    dl.textContent = 'ダウンロード（インターネットにつないで開き直してください）';
  }

  const st = $('upState');
  const newer = !hoff && latestFw && boardFw && compareVersion(latestFw.version, boardFw) > 0;
  if (!boardFw) { st.textContent = '本体の版を確かめるには「接続」を押してください。'; st.className = 'up-state'; }
  else if (!latestFw) { st.textContent = ''; st.className = 'up-state'; }
  else if (newer) { st.textContent = `新しい版 v${latestFw.version} があります。下の手順で書き込んでください。`; st.className = 'up-state new'; }
  else { st.textContent = '✓ 本体は最新の版です。'; st.className = 'up-state ok'; }

  $('fwNotice').hidden = !newer || !$('update').hidden;
  if (latestFw) $('fwNoticeVer').textContent = `v${latestFw.version}`;
  if (typeof updateOtaUI === 'function') updateOtaUI();
}

// ---- HOFF01: Bluetooth で書き込む (OTA) ----
// 本体の 0050 (命令) / 0051 (データ) / 0052 (状態) を使う。配布中のファイルは web/firmware/hoff01.json に書いてある
const OTA_CTRL_UUID   = uuid('0050');
const OTA_DATA_UUID   = uuid('0051');
const OTA_STATUS_UUID = uuid('0052');
let hoffFw = null;      // { date, file, size }
let otaBusy = false;
const OTA_ERR = {
  1: '本体の電源を入れてから 3 分を過ぎました。本体の電源を入れ直して、3 分以内にもう一度押してください。',
  2: '本体が書き込みを始められませんでした（ファイルが大きすぎる、など）。',
  3: '本体のフラッシュに書けませんでした。',
  4: 'データが最後まで届きませんでした。',
  5: 'ファイルの中身が正しくありませんでした（壊れている、または HOFF01 用ではない）。前のプログラムのままです。',
  6: 'データが届かなくなったので、本体が書き込みをやめました。',
  7: '途中で接続が切れました。前のプログラムのままです。',
  8: '書き込みをやめました。',
};
function parseOta(dv) {
  return { state: dv.getUint8(0), err: dv.getUint8(1), mtu: dv.getUint16(2, true),
           received: dv.getUint32(4, true), size: dv.getUint32(8, true), left: dv.getUint16(12, true) };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function loadHoffFirmware() {
  try {
    const r = await fetch('firmware/hoff01.json', { cache: 'no-store' });
    if (r.ok) hoffFw = await r.json();
  } catch {}
  updateOtaUI();
}

function updateOtaUI() {
  const has = isConnected() && !!chars.otaCtrl && !!chars.otaData && !!chars.otaStatus;
  const info = $('otaInfo');
  if (otaBusy) return;
  if (!isConnected()) info.textContent = '「接続」を押すと書き込めます。';
  else if (!has) info.textContent = 'この本体のプログラムは Bluetooth での書き込みに対応していません。一度だけ、下の「J3 から書き込む」で新しいプログラムを書き込んでください。';
  else info.textContent = hoffFw ? `配布中のプログラム: ${hoffFw.date} 版` : '配布中のプログラムを読み込めませんでした（インターネットにつないで開き直してください）。ファイルを選んで書き込むことはできます。';
  info.className = 'up-state';
  $('otaStart').disabled = !has || !hoffFw;
  $('otaFileLabel').setAttribute('aria-disabled', String(!has));
  $('otaFile').disabled = !has;
}

// 長い処理を GATT の順番待ちに入れる (時間切れにしない)
function enqueueLong(fn) {
  return new Promise((resolve, reject) => {
    queue = queue.then(() => fn().then(resolve, reject)).catch(() => {});
  });
}

async function otaWriteData(pk) {
  for (let tries = 0; ; tries++) {
    try {
      if (chars.otaData.writeValueWithoutResponse) await chars.otaData.writeValueWithoutResponse(pk);
      else await chars.otaData.writeValue(pk);
      return;
    } catch (e) {
      if (tries >= 8 || !isConnected()) throw e;
      await sleep(30);
    }
  }
}

function otaProgress(text, ratio) {
  $('otaProg').hidden = false;
  $('otaText').textContent = text;
  if (ratio != null) $('otaBar').value = Math.round(ratio * 100);
}

async function otaRun(buf, label) {
  const u8 = new Uint8Array(buf);
  // ESP32 のプログラムは先頭が 0xE9。12 バイト目からがチップの番号 (ESP32-H2 = 16)
  if (u8.length < 32 || u8[0] !== 0xE9) { showToast('ESP32 のプログラム（.bin）ではありません', 'ng'); return; }
  if ((u8[12] | (u8[13] << 8)) !== 16) { showToast('ESP32-H2（HOFF01）用のプログラムではありません', 'ng'); return; }
  if (!confirm(`${label} を本体に書き込みます。よろしいですか？\n（1 分ほどかかります。その間サーボはセンターで止まります）`)) return;

  otaBusy = true;
  setEnabled(false);
  $('otaStart').disabled = true;
  $('otaFileLabel').setAttribute('aria-disabled', 'true');
  $('otaInfo').textContent = '書き込み中です。このページを閉じたり、本体の電源を切ったりしないでください。';
  $('otaInfo').className = 'up-state new';
  otaProgress('準備中…', 0);
  let ok = false;
  try {
    await enqueueLong(async () => {
      let st = parseOta(await chars.otaStatus.readValue());
      if (st.left === 0) throw new Error(OTA_ERR[1]);
      const begin = new DataView(new ArrayBuffer(5));
      begin.setUint8(0, 1);
      begin.setUint32(1, u8.length, true);
      await chars.otaCtrl.writeValueWithResponse(begin.buffer);
      // 本体が書き込みの準備をするのを待つ
      for (let i = 0; i < 50; i++) {
        st = parseOta(await chars.otaStatus.readValue());
        if (st.state === 1 || st.state === 4) break;
        await sleep(100);
      }
      if (st.state === 4) throw new Error(OTA_ERR[st.err] || `失敗しました（理由 ${st.err}）`);
      if (st.state !== 1) throw new Error('本体が書き込みを始めませんでした。');
      const chunk = Math.min(244, Math.max(23, st.mtu) - 3) - 4;   // 1 回に送るデータの量 (先頭 4 バイトは位置)
      const WINDOW = 24;     // 返事を待たずに続けて送る数
      const t0 = performance.now();
      let off = 0;
      while (off < u8.length) {
        let sent = off;
        for (let i = 0; i < WINDOW && sent < u8.length; i++) {
          const n = Math.min(chunk, u8.length - sent);
          const pk = new Uint8Array(4 + n);
          new DataView(pk.buffer).setUint32(0, sent, true);
          pk.set(u8.subarray(sent, sent + n), 4);
          await otaWriteData(pk);
          sent += n;
        }
        // 本体が書き終わるのを待つ。進まなくなったら、本体が受け取ったところから送り直す
        let last = -1, same = 0;
        for (;;) {
          st = parseOta(await chars.otaStatus.readValue());
          if (st.state === 4) throw new Error(OTA_ERR[st.err] || `失敗しました（理由 ${st.err}）`);
          if (st.received >= sent) break;
          if (st.received === last) { if (++same >= 4) break; } else { same = 0; last = st.received; }
          await sleep(20);
        }
        off = st.received;
        const sec = (performance.now() - t0) / 1000;
        const kbps = off / 1024 / Math.max(sec, 0.1);
        const rest = kbps > 0 ? Math.round((u8.length - off) / 1024 / kbps) : 0;
        otaProgress(`${Math.floor(off / 1024)} / ${Math.floor(u8.length / 1024)} KB（${kbps.toFixed(1)} KB/秒、あと約 ${rest} 秒）`, off / u8.length);
      }
      otaProgress('本体が中身を確かめています…', 1);
      expectDisconnect(30000);   // 確かめたら本体が再起動するので、つなぎ直す
      await chars.otaCtrl.writeValueWithResponse(new Uint8Array([2]));
      for (let i = 0; i < 100; i++) {
        st = parseOta(await chars.otaStatus.readValue());
        if (st.state === 3 || st.state === 4) break;
        await sleep(100);
      }
      if (st.state === 4) throw new Error(OTA_ERR[st.err] || `失敗しました（理由 ${st.err}）`);
      if (st.state !== 3) throw new Error('本体から完了の知らせがありませんでした。');
      ok = true;
    });
  } catch (e) {
    expectDisconnect(0);
    otaBusy = false;
    otaProgress('失敗しました', null);
    $('otaInfo').textContent = errText(e);
    $('otaInfo').className = 'up-state new';
    showToast('書き込めませんでした', 'ng');
    if (isConnected()) {
      setEnabled(true);
      try { await enqueueOp(() => chars.otaCtrl.writeValueWithResponse(new Uint8Array([3]))); } catch {}
    }
    $('otaStart').disabled = !hoffFw || !isConnected();
    $('otaFileLabel').setAttribute('aria-disabled', String(!isConnected()));
    return;
  }
  otaBusy = false;
  if (ok) {
    otaProgress('完了しました。本体が再起動しています…', 1);
    $('otaInfo').textContent = '✓ 書き込みました。本体が再起動したら自動でつなぎ直します。';
    $('otaInfo').className = 'up-state ok';
    showToast('書き込みました');
  }
}

$('otaStart').addEventListener('click', async () => {
  if (!hoffFw) return;
  try {
    otaProgress('ファイルを読み込んでいます…', 0);
    const r = await fetch(`firmware/${hoffFw.file}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await otaRun(await r.arrayBuffer(), `配布中のプログラム（${hoffFw.date} 版）`);
  } catch (e) {
    showToast('ファイルを読み込めませんでした: ' + errText(e), 'ng');
  }
});
$('otaFile').addEventListener('change', async () => {
  const f = $('otaFile').files[0];
  $('otaFile').value = '';
  if (f) await otaRun(await f.arrayBuffer(), f.name);
});
loadHoffFirmware();
let device = null;
const chars = {};

function setStatus(text, cls = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'status ' + cls;
}

function isConnected() {
  return !!(device && device.gatt.connected);
}

function setEnabled(on) {
  document.querySelectorAll('#params input, #params button, .actions button, #dbgInfo').forEach(el => el.disabled = !on);
}
setEnabled(false);

let toastTimer = null;
function showToast(text, cls = '') {
  const el = $('toast');
  el.textContent = text;
  el.className = 'toast show ' + cls;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.className = 'toast ' + cls, 2500);
}

// 本体に保存していない変更があるか
function setDirty(on) {
  $('dirty').hidden = !on;
}

const f32 = v => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v, true); return b.buffer; };

// ---- モード切り替え ----
function showMode(mode) {
  $('home').hidden = true;
  $('modeTabs').hidden = false;
  $('tune').hidden = mode !== 'tune';
  $('blackbox').hidden = mode !== 'blackbox';
  $('update').hidden = mode !== 'update';
  $('debug').hidden = mode === 'update';
  updateFwUI();
  document.body.classList.toggle('wide', mode === 'blackbox');
  document.querySelectorAll('#modeTabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  if (mode === 'blackbox' && typeof bbOnShow === 'function') bbOnShow();
}
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => showMode(b.dataset.mode)));

// ---- GATT 操作の順番待ち ----
// GATT 操作は同時に1つしかできないので、順番に実行する。
// 同じ項目の書き込みが溜まったら最新の値だけ送る。
// 応答が返らない操作があっても後ろが止まらないよう、1つの操作は最大 5 秒で打ち切る。
let queue = Promise.resolve();
const pending = new Map();
const OP_TIMEOUT_MS = 5000;

function withTimeout(promise) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('本体から応答がありません')), OP_TIMEOUT_MS)),
  ]);
}

function enqueueWrite(key, fn) {
  const already = pending.has(key);
  pending.set(key, fn);
  if (already) return;
  queue = queue.then(() => {
    const job = pending.get(key);
    pending.delete(key);
    if (!job) return;
    return withTimeout(job());
  }).catch(err => { console.error(err); setStatus('書き込み失敗: ' + err.message, 'err'); });
}

// 結果を待てる版 (ブラックボックスのコマンドに使う)
function enqueueOp(fn) {
  return new Promise((resolve, reject) => {
    queue = queue.then(() => withTimeout(fn()).then(resolve, reject)).catch(() => {});
  });
}

function resetQueue() {
  pending.clear();
  queue = Promise.resolve();
}

// ---- 角度調整モード ----
const values = {};   // 本体の今の設定値

function showValue(p, v) {
  const input = $(p.id);
  values[p.id] = v;
  if (p.kind === 'range') {
    input.value = v;
    $(p.id + 'Val').textContent = p.fmt(v);
  } else if (p.kind === 'check') {
    input.checked = v >= 0.5;
  } else if (p.kind === 'choice') {
    const i = Math.round(v);
    input.querySelectorAll('input').forEach(r => r.checked = Number(r.value) === i);
    $(p.id + 'Val').textContent = p.fmt(i);
  }
  updateSourceUI();
}

// 比率の決め方に合わせて、受信機の設定欄を出したり隠したりする
function updateSourceUI() {
  const hasPwm = !!chars.source;
  const hasPot = !!chars.potRatioLow && !isHoff();   // ボリュームは本体 v2.9 以降 (HOFF01 には無い)
  const src = Math.round(values.source || 0);
  const pwm = hasPwm && src === SOURCE.pwm;
  const pot = hasPot && src === SOURCE.pot;
  $('sourceRow').hidden = !hasPwm;
  $('sourcePot').hidden = !hasPot;
  $('source').classList.toggle('three', hasPot);
  $('source').classList.toggle('two', !hasPot);
  $('sourceHint').textContent = hasPot
    ? '「受信機」はプロポのダイヤルやスイッチ（D10）、「ボリューム」は本体につないだつまみ（A1）で比率を変えます。'
    : isHoff() ? '「受信機」にすると、プロポのダイヤルやスイッチで比率を変えられます（HOFF01 の J1 につないだ受信機の信号）。'
    : '「受信機」にすると、プロポのダイヤルやスイッチで比率を変えられます（受信機の信号を D10 につなぎます）。';
  $('pwmGroup').hidden = !pwm;
  $('potGroup').hidden = !pot;
  $('ratioRow').hidden = pot;   // ボリュームのときは使わない
  $('ratioName').textContent = pwm ? '信号が無いときの比率' : '比率';
  $('ratioHint').textContent = pwm
    ? '受信機の信号が来ていないときは、この比率を使います'
    : 'サーボ角 ＝ ボードの傾き × 比率';
  if (values.pwmLow !== undefined) $('pwmLowEcho').textContent = usFmt(values.pwmLow);
  if (values.pwmHigh !== undefined) $('pwmHighEcho').textContent = usFmt(values.pwmHigh);
}

async function readAll() {
  for (const p of PARAMS) {
    if (!chars[p.id]) continue;
    const dv = await chars[p.id].readValue();
    showValue(p, dv.getFloat32(0, true));
  }
  await readLedTilt();
}

// 傾きの LED 表示 (HOFF01 の本体だけ)。本体は「止める」を持つので、画面のチェックはその逆
async function readLedTilt() {
  $('ledTiltRow').hidden = !chars.ledTiltOff;
  if (!chars.ledTiltOff) return;
  const dv = await chars.ledTiltOff.readValue();
  $('ledTilt').checked = dv.getFloat32(0, true) < 0.5;
}
$('ledTilt').addEventListener('change', async () => {
  const on = $('ledTilt').checked;
  if (!chars.ledTiltOff) return;
  try {
    await enqueueOp(() => chars.ledTiltOff.writeValueWithResponse(f32(on ? 0 : 1)));
    showToast(on ? '傾きの LED 表示を ON にしました' : '傾きの LED 表示を OFF にしました');
  } catch (e) {
    $('ledTilt').checked = !on;
    showToast('切り替えられませんでした', 'ng');
  }
});

function onStatus(e) {
  const dv = e.target.value;
  const board = dv.getFloat32(0, true);
  const us = dv.getFloat32(4, true);
  $('board').textContent = `${board.toFixed(1)}°`;
  $('servo').textContent = `${us.toFixed(0)} µs`;
  // 500～2500us → -90～+90°
  showRiderLean((us - 1500) / 1000 * 90);

  // 新しいファームウェアは 受信機の信号・今の比率・基準姿勢の有無 も送ってくる
  if (dv.byteLength >= 20) {
    lastPwmUs = dv.getFloat32(8, true);
    const ratio = dv.getFloat32(12, true);
    refValid = dv.getFloat32(16, true) >= 0.5;
    const src = Math.round(values.source || 0);
    const pwmText = lastPwmUs > 0 ? `${lastPwmUs.toFixed(0)} µs` : '信号なし';
    $('pwmNow').textContent = pwmText;
    const from = src === SOURCE.pwm ? '受信機 ' + pwmText
               : src === SOURCE.pot ? `ボリューム ${potText()}` : 'アプリ';
    $('liveRatio').innerHTML = `比率 <b>× ${ratio.toFixed(2)}</b>（${from}）`;
    $('liveRatio').hidden = false;
    $('refMissing').hidden = refValid;
  }
}
let lastPwmUs = 0;
let refValid = true;

// ボリュームの位置 (本体 v2.9 以降が 10Hz で送ってくる)
let lastPot = null;
const potText = () => lastPot === null ? '-' : `${Math.round(lastPot * 100)}%`;
function onPot(e) {
  lastPot = e.target.value.getFloat32(0, true);
  $('potNow').textContent = potText();
}

// イラストを接地点を中心に回す (+ で右に傾く)
function showRiderLean(deg) {
  $('riderImg').style.transform = `rotate(${deg.toFixed(1)}deg)`;
}
showRiderLean(0);

// ---- 接続 ----
// 「接続」ボタン: 一覧から HangOff を選んで接続する
async function pickAndConnect() {
  if (!navigator.bluetooth) {
    setStatus('このブラウザは Bluetooth に対応していません（Android は Chrome、iPhone は Bluefy で開いてください）', 'err');
    return;
  }
  cancelAutoConnect();   // 自動接続の待ち受けを先に止める
  let dev;
  try {
    setStatus('一覧から HangOff を選んでください…');
    dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
  } catch (err) {
    if (err && err.name === 'NotFoundError') setStatus('未接続');   // 一覧を閉じた
    else setStatus('一覧から選べませんでした: ' + errText(err), 'err');
    return;
  }
  try {
    await connect(dev);
  } catch (err) {
    setStatus('接続失敗: ' + errText(err), 'err');
  }
}

// エラーの内容を文字にする (Bluefy は message の無いエラーを返すことがある)
function errText(err) {
  if (err == null) return '不明なエラー';
  if (typeof err === 'string') return err;
  const parts = [err.message, err.name, err.code].filter(v => v !== undefined && v !== null && v !== '');
  if (parts.length) return parts.join(' / ');
  try { const s = JSON.stringify(err); if (s && s !== '{}') return s; } catch {}
  return String(err);
}

// あると便利だが、無くても動くもの: 失敗しても接続は続ける (デバッグモニターに書く)
async function optionalStep(label, fn) {
  try { await fn(); return true; }
  catch (err) { console.warn(label, err); dbgAdd(`${label} に失敗: ${errText(err)}`, true); return false; }
}

// iPhone (Bluefy) では、電波の待ち受け (watchAdvertisements) の間「接続」ボタンが効かなくなった
const IS_IOS = /iPhone|iPad|iPod|Bluefy/i.test(navigator.userAgent);
const AUTO_WAIT_MS = 20000;   // 自動接続で電波を待つ長さ
let stopAutoWatch = null;     // 自動接続の待ち受けを止める関数

function cancelAutoConnect() {
  if (stopAutoWatch) { stopAutoWatch(); stopAutoWatch = null; }
}

// 前回接続した HangOff に、一覧を出さずに自動でつなぐ (対応ブラウザのみ)
async function autoConnect() {
  if (IS_IOS) return;   // iPhone では自動接続をしない (「接続」ボタンでつなぐ)
  if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return;
  let devices;
  try { devices = await navigator.bluetooth.getDevices(); } catch { return; }
  const dev = devices.find(d => (d.name || '').startsWith('HangOff')) || devices[0];
  if (!dev || isConnected()) return;

  setStatus('前回の HangOff を探しています…（「接続」でも選べます）');
  if (dev.watchAdvertisements) {
    // 電波が届いたら接続する。届かなければ、しばらくしてあきらめる
    const ac = new AbortController();
    let timer = null;
    const onAdv = () => {
      cancelAutoConnect();
      connect(dev).catch(() => setStatus('未接続'));
    };
    stopAutoWatch = () => {
      clearTimeout(timer);
      dev.removeEventListener('advertisementreceived', onAdv);
      try { ac.abort(); } catch {}
    };
    dev.addEventListener('advertisementreceived', onAdv);
    try {
      await dev.watchAdvertisements({ signal: ac.signal });
      timer = setTimeout(() => {
        cancelAutoConnect();
        if (!isConnected()) setStatus('未接続（「接続」を押してください）');
      }, AUTO_WAIT_MS);
      return;
    } catch {
      cancelAutoConnect();
    }
  }
  try { await connect(dev); } catch { setStatus('未接続'); }
}

let userDisconnect = false;
// 本体がわざと切断するとき (記録の準備) は、この時刻まで再接続を続ける
let reconnectUntil = 0;
function expectDisconnect(ms) {
  reconnectUntil = Date.now() + ms;
}

async function getOptional(service, id) {
  try { return await service.getCharacteristic(id); } catch { return null; }
}

async function connect(dev) {
  if (device !== dev) {
    if (device) device.removeEventListener('gattserverdisconnected', onDisconnected);
    device = dev;
    device.addEventListener('gattserverdisconnected', onDisconnected);
  }
  // どの段階で失敗したかを、エラーの表示に入れる
  let step = '';
  const at = s => { step = s; setStatus(`接続中…（${s}）`); };
  try {
    at('つなぐ');
    // 本体が電波を止めているとき、ブラウザによっては接続がいつまでも終わらないので 10 秒で打ち切る
    const server = await Promise.race([
      device.gatt.connect(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('接続がタイムアウトしました')), 10000)),
    ]);
    at('サービス');
    const service = await server.getPrimaryService(SERVICE);
    at('設定の項目');
    for (const p of PARAMS) {
      chars[p.id] = p.optional ? await getOptional(service, p.uuid) : await service.getCharacteristic(p.uuid);
    }
    $('axisRow').hidden = !chars.axis;
    at('本体の版');
    await readFirmwareVersion(service);
    // 基準姿勢の記録は新しいファームウェアだけ (古いものは「今の傾きを水平にする」)
    $('reference').hidden = $('refNote').hidden = !chars.source;
    $('level').hidden = !!chars.source;
    updateSourceUI();
    at('命令の項目');
    chars.command = await service.getCharacteristic(COMMAND_UUID);
    chars.status  = await service.getCharacteristic(STATUS_UUID);
    // 保存結果の通知 (古いファームウェアには無い)
    at('保存結果の通知');
    chars.result = await getOptional(service, RESULT_UUID);
    if (chars.result) {
      chars.result.addEventListener('characteristicvaluechanged', onResult);
      await optionalStep('保存結果の通知', () => chars.result.startNotifications());
      // 保存のために本体が切断した後なら、残っている結果を読む
      if (saveResolve) {
        const r = (await chars.result.readValue()).getUint8(0);
        if (r && saveResolve) { saveResolve(r); saveResolve = null; }
      }
    }
    // ブラックボックス (古いファームウェアには無い)
    at('ブラックボックスの項目');
    chars.logCtrl   = await getOptional(service, LOG_CTRL_UUID);
    chars.logStatus = await getOptional(service, LOG_STATUS_UUID);
    chars.logData   = await getOptional(service, LOG_DATA_UUID);
    chars.logEnable = await getOptional(service, LOG_ENABLE_UUID);
    chars.ledTiltOff = await getOptional(service, LED_TILT_OFF_UUID);
    chars.otaCtrl   = await getOptional(service, OTA_CTRL_UUID);
    chars.otaData   = await getOptional(service, OTA_DATA_UUID);
    chars.otaStatus = await getOptional(service, OTA_STATUS_UUID);
    updateFwUI();
    // デバッグモニター (古いファームウェアには無い)
    at('デバッグモニター');
    chars.debug = await getOptional(service, DEBUG_UUID);
    let debugOn = false;
    if (chars.debug) {
      chars.debug.addEventListener('characteristicvaluechanged', onDebug);
      debugOn = await optionalStep('デバッグモニター', () => chars.debug.startNotifications());
    }
    $('dbgNote').textContent = !chars.debug
      ? 'この本体のプログラムはデバッグモニターに対応していません（本体 v2.7 以降が必要）。'
      : debugOn ? '本体からのメッセージ（シリアルモニタと同じ内容）が表示されます。'
                : 'このブラウザでは本体からのメッセージを受け取れませんでした。';

    at('設定の読み込み');
    await readAll();
    at('状態の通知');
    chars.status.addEventListener('characteristicvaluechanged', onStatus);
    await chars.status.startNotifications();
    at('ボリュームの通知');
    chars.pot = await getOptional(service, POT_UUID);
    if (chars.pot) {
      chars.pot.addEventListener('characteristicvaluechanged', onPot);
      await optionalStep('ボリュームの通知', () => chars.pot.startNotifications());
    }
    at('ブラックボックスの通知');
    if (typeof bbOnConnected === 'function') await optionalStep('ブラックボックスの通知', () => bbOnConnected());

    setEnabled(true);
    setStatus(`接続済み: ${device.name || 'HangOff'}`, 'on');
    $('connect').textContent = '切断';
    dbgAdd('接続しました', true);
    if (chars.debug) requestInfo();
  } catch (err) {
    console.error(step, err);
    dbgAdd(`接続失敗（${step}）: ${errText(err)}`, true);
    try { device.gatt.disconnect(); } catch {}   // 途中の接続も取り消す
    throw new Error(`${step}: ${errText(err)}`);
  }
}

let reconnecting = false;

async function onDisconnected() {
  if (reconnecting) return;   // 再接続の試行中に起きた切断は、今の再接続ループに任せる
  resetQueue();
  setEnabled(false);
  $('connect').textContent = '接続';
  $('board').textContent = '--';
  $('servo').textContent = '--';
  $('liveRatio').hidden = true;
  lastPwmUs = 0;
  lastPot = null;
  $('potNow').textContent = '-';
  dbgAdd('切断されました', true);
  if (typeof bbOnDisconnected === 'function') bbOnDisconnected();
  if (userDisconnect) { userDisconnect = false; setStatus('切断しました'); return; }

  // 保存時や電波が弱くて切れたときは自動で再接続する
  const planned = Date.now() < reconnectUntil;
  reconnecting = true;
  try {
    for (let i = 1; i <= 5 || Date.now() < reconnectUntil; i++) {
      setStatus(planned ? '本体がメモリに保存中です。終わったら自動で再接続します…' : `切断されました。再接続しています…（${i}/5）`);
      await new Promise(r => setTimeout(r, 1000));
      try { await connect(device); reconnectUntil = 0; return; } catch {}
    }
  } finally {
    reconnecting = false;
  }
  reconnectUntil = 0;
  setStatus('切断されました。「接続」を押してください', 'err');
}

$('connect').addEventListener('click', () => {
  if (isConnected()) { userDisconnect = true; device.gatt.disconnect(); }
  else pickAndConnect();
});

for (const p of PARAMS) {
  const input = $(p.id);
  if (p.kind === 'range') {
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      $(p.id + 'Val').textContent = p.fmt(v);
      values[p.id] = v;
      updateSourceUI();
      setDirty(true);
      enqueueWrite(p.id, () => chars[p.id].writeValueWithResponse(f32(v)));
    });
  } else if (p.kind === 'check') {
    input.addEventListener('change', () => {
      setDirty(true);
      enqueueWrite(p.id, () => chars[p.id].writeValueWithResponse(f32(input.checked ? 1 : 0)));
    });
  } else if (p.kind === 'choice') {
    input.addEventListener('change', e => {
      const i = Number(e.target.value);
      $(p.id + 'Val').textContent = p.fmt(i);
      values[p.id] = i;
      updateSourceUI();
      setDirty(true);
      enqueueWrite(p.id, async () => {
        await chars[p.id].writeValueWithResponse(f32(i));
        if (p.id === 'axis') {
          showToast(chars.source && refValid
            ? `${AXIS_NAMES[i]} 軸に切り替えました（0° は記録した基準姿勢）`
            : `${AXIS_NAMES[i]} 軸に切り替え、今の向きを 0° にしました`);
        }
      });
    });
  }
}

// 受信機の今の信号を下限・上限にする
function setPwmEnd(id) {
  if (!(lastPwmUs > 0)) { showToast('受信機の信号が来ていません。配線と受信機の電源を確認してください', 'ng'); return; }
  const p = PARAMS.find(q => q.id === id);
  const v = Math.round(lastPwmUs / 10) * 10;
  showValue(p, v);
  setDirty(true);
  enqueueWrite(id, () => chars[id].writeValueWithResponse(f32(v)));
}
$('pwmSetLow').addEventListener('click', () => setPwmEnd('pwmLow'));
$('pwmSetHigh').addEventListener('click', () => setPwmEnd('pwmHigh'));

// 水平記憶・初期値に戻す (本体側で値が変わるので読み直す)
function sendCommand(cmd, doneText) {
  enqueueWrite('cmd' + cmd, async () => {
    await chars.command.writeValueWithResponse(new Uint8Array([cmd]));
    await readAll();
    setDirty(true);
    showToast(doneText);
  });
}

$('level').addEventListener('click', () => sendCommand(CMD.level, '今の傾きを水平にしました'));
$('defaults').addEventListener('click', () => {
  if (confirm('設定を初期値に戻しますか？')) sendCommand(CMD.defaults, '初期値に戻しました');
});

// ---- 保存 ----
let saveResolve = null;

function onResult(e) {
  const r = e.target.value.getUint8(0);
  if (r && saveResolve) { saveResolve(r); saveResolve = null; }   // 0 は「保存を受け付けた」
}

function setSaveButton(text, cls) {
  const btn = $('save');
  btn.textContent = text;
  btn.classList.remove('ok', 'ng');
  if (cls) btn.classList.add(cls);
}

// 保存を伴うコマンドを送り、結果 (RESULT の値 / 'timeout') を待つ。
// v2.4 までの本体は保存のためにいったん切断するので、再接続して結果を読むまで待つ
// (結果通知が無い古いファームウェアなら書き込み完了で成功とみなす)
async function commandWithResult(cmd) {
  const result = new Promise(resolve => {
    saveResolve = resolve;
    setTimeout(() => { if (saveResolve === resolve) { saveResolve = null; resolve('timeout'); } }, 20000);
  });
  expectDisconnect(15000);
  let written = false;
  enqueueWrite('cmd' + cmd, async () => {
    await chars.command.writeValueWithResponse(new Uint8Array([cmd]));
    written = true;
    if (!chars.result && saveResolve) { saveResolve(RESULT.saveOk); saveResolve = null; }
  });
  const r = await result;
  // v2.5 以降は接続したまま保存するので、結果が届いたら「わざとの切断」の待ちを終える
  if (isConnected()) reconnectUntil = 0;
  return { r, written };
}

async function save() {
  const btn = $('save');
  btn.disabled = true;
  setSaveButton('保存中…');

  const { r, written } = await commandWithResult(CMD.save);
  if (r === RESULT.saveOk) {
    setDirty(false);
    setSaveButton('✓ 保存しました', 'ok');
    showToast('✓ 本体に保存しました', 'ok');
  } else if (r === RESULT.saveFail) {
    setSaveButton('✕ 保存に失敗しました', 'ng');
    showToast('保存に失敗しました。もう一度押してください', 'ng');
  } else {
    setSaveButton('? 確認できませんでした', 'ng');
    showToast(written ? '保存結果を確認できませんでした' : '本体に届きませんでした。接続を確認してください', 'ng');
  }

  // 結果表示のあと元に戻す (切断中なら再接続時に有効になる)
  setTimeout(() => {
    setSaveButton('本体に保存');
    btn.disabled = !isConnected();
  }, 2000);
}

$('save').addEventListener('click', save);

// ---- 基準姿勢の記録 ----
// 本体が1秒間測って記録し、そのまま本体に保存する
async function captureReference() {
  const btn = $('reference');
  btn.disabled = true;
  btn.classList.remove('ok', 'ng');
  btn.textContent = '測定中… 動かさないでください';
  showToast('そのまま約1秒、動かさないでください');

  const { r, written } = await commandWithResult(CMD.reference);
  if (r === RESULT.saveOk) {
    setDirty(false);
    refValid = true;
    $('refMissing').hidden = true;
    btn.textContent = '✓ 基準姿勢を記録しました';
    btn.classList.add('ok');
    showToast('✓ 基準姿勢を記録して、本体に保存しました', 'ok');
  } else if (r === RESULT.refMoved) {
    btn.textContent = '✕ 動いていました';
    btn.classList.add('ng');
    showToast('測定中に動いていたので記録しませんでした。止めてからもう一度押してください', 'ng');
  } else if (r === RESULT.saveFail) {
    btn.textContent = '✕ 保存に失敗しました';
    btn.classList.add('ng');
    showToast('保存に失敗しました。もう一度押してください', 'ng');
  } else {
    btn.textContent = '? 確認できませんでした';
    btn.classList.add('ng');
    showToast(written ? '結果を確認できませんでした' : '本体に届きませんでした。接続を確認してください', 'ng');
  }

  setTimeout(() => {
    btn.textContent = '基準姿勢を記録';
    btn.classList.remove('ok', 'ng');
    btn.disabled = !isConnected();
  }, 2500);
}

$('reference').addEventListener('click', captureReference);

// ---- デバッグモニター ----
// 本体は 1 行を 20 バイトずつに分けて送ってくる (行の終わりは '\n')。
// 日本語の文字が途中で切れることがあるので、バイトのままつないでから文字にする。
const DBG_MAX_LINES = 300;
const dbgDecoder = new TextDecoder();
let dbgPartial = '';

function dbgAdd(text, fromApp = false) {
  const log = $('dbgLog');
  const d = new Date();
  const t = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const line = document.createElement('div');
  const ts = document.createElement('span');
  ts.className = 't';
  ts.textContent = t + ' ';
  const body = document.createElement('span');
  if (fromApp) body.className = 'app';
  body.textContent = fromApp ? `[アプリ] ${text}` : text;
  line.append(ts, body);
  log.append(line);
  while (log.childElementCount > DBG_MAX_LINES) log.firstElementChild.remove();
  if ($('dbgScroll').checked) log.scrollTop = log.scrollHeight;
}

function onDebug(e) {
  const v = e.target.value;
  dbgPartial += dbgDecoder.decode(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), { stream: true });
  let i;
  while ((i = dbgPartial.indexOf('\n')) >= 0) {
    dbgAdd(dbgPartial.slice(0, i));
    dbgPartial = dbgPartial.slice(i + 1);
  }
}

function requestInfo() {
  enqueueWrite('info', () => chars.command.writeValueWithResponse(new Uint8Array([CMD.info])));
}

$('dbgInfo').addEventListener('click', requestInfo);
$('dbgClear').addEventListener('click', () => { $('dbgLog').textContent = ''; });

// 全部のスクリプトを読み込んでから自動接続を始める
window.addEventListener('load', () => {
  loadLatestFirmware();
  autoConnect();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js');
  }
});
