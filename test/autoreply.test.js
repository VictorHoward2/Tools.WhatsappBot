import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import { createAutoReply, readConfig } from '../src/autoreply.js';
import { createGeminiReply } from '../src/gemini.js';

const phone = '84912345678@s.whatsapp.net';
const lid = '1234567890@lid';
const start = Date.UTC(2026, 0, 1);

function message(id, remoteJid = phone, options = {}) {
  const { fromMe = false, timestamp = start, content = { conversation: 'Chào bạn' } } = options;
  return { key: { id, remoteJid, fromMe }, messageTimestamp: timestamp / 1000, message: content };
}

test('chỉ trả lời tin nhắn văn bản mới trong cuộc trò chuyện riêng', async () => {
  const handle = createAutoReply({ ...readConfig({ FIXED_GEMINI_YIELD_ON_READ: 'false' }), now: () => start });
  const sent = [];
  const client = { isConnected: () => true, deliver: async jid => sent.push(jid) };
  await handle({ type: 'append', messages: [message('history')] }, client);
  await handle({ type: 'notify', requestId: 'resend', messages: [message('resend')] }, client);
  await handle({ type: 'notify', messages: [
    message('me', phone, { fromMe: true }),
    message('status', 'status@broadcast'),
    message('group', '123@g.us'),
    message('old', phone, { timestamp: start - 180_000 }),
    message('image', phone, { content: { imageMessage: {} } }),
  ] }, client);
  assert.deepEqual(sent, []);
  await handle({ type: 'notify', messages: [message('fresh')] }, client);
  assert.deepEqual(sent, [phone]);
});

test('số điện thoại và LID dùng chung thời gian nghỉ khi hai sự kiện đến đồng thời', async () => {
  let time = start;
  const config = readConfig({ FIXED_COOLDOWN_MINUTES: '1', FIXED_GEMINI_ONLY_NUMBERS: '+84912345678', FIXED_GEMINI_YIELD_ON_READ: 'false' });
  const handle = createAutoReply({ ...config, now: () => time });
  const sent = [];
  let release;
  const sending = new Promise(resolve => { release = resolve; });
  const client = {
    isConnected: () => true,
    getPhoneJid: async () => phone,
    async deliver(jid) {
      sent.push(jid);
      await sending;
    },
  };
  const receive = (...messages) => handle({ type: 'notify', messages }, client);

  const pending = receive(message('first'));
  try {
    await receive(message('second', lid), message('outside-allowlist', '66812345678@s.whatsapp.net'));
    assert.deepEqual(sent, [phone]);
  } finally {
    release();
  }
  await pending;
  time += 60_000;
  await receive(message('first', lid), message('second', lid));
  assert.deepEqual(sent, [phone]);
  await receive(message('third', lid, { timestamp: time }));
  assert.deepEqual(sent, [phone, lid]);
});

test('Gemini dùng đúng hồ sơ, tách ngữ cảnh từng người và trả lời dự phòng nếu API lỗi', async () => {
  const otherPhone = '66812345678@s.whatsapp.net';
  const requests = [];
  const sent = [];
  const errors = [];
  let time = start;
  const config = readConfig({
    BOT_REPLY_MODE: 'gemini', GEMINI_API_KEY: 'fake-test-key', GEMINI_PROFILE: 'Xưng mình/bạn.',
    GEMINI_COOLDOWN_SECONDS: '1', FIXED_GEMINI_REPLY_TEXT: 'Mình sẽ chuyển lại lời nhắn nhé.',
    FIXED_GEMINI_YIELD_ON_READ: 'false',
  });
  const generateReply = createGeminiReply(config.gemini, { async fetchContent(url, options) {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    assert.equal(options.headers['x-goog-api-key'], 'fake-test-key');
    requests.push(JSON.parse(options.body));
    if (requests.length === 4) return new Response(null, { status: 429 });
    return Response.json({ candidates: [{
      finishReason: 'STOP', content: { parts: [{ text: 'riêng tư', thought: true }, { text: 'Chào bạn!' }] },
    }] });
  } });
  const handle = createAutoReply({
    ...config, generateReply, now: () => time, onGenerateError: error => errors.push(error.message),
  });
  const client = {
    isConnected: () => true,
    async deliver(jid, text) { sent.push([jid, text]); },
  };
  const receive = async (id, jid, text) => {
    await handle({ type: 'notify', messages: [message(id, jid, {
      timestamp: time, content: { conversation: text },
    })] }, client);
    time += 1000;
  };

  await receive('first', phone, 'Mình hỏi về lịch thứ Hai.');
  await receive('other', otherPhone, 'Xin chào.');
  await receive('follow-up', phone, 'Thứ Ba thì sao?');
  await receive('fallback', phone, 'Bạn hỏi lại giúp mình nhé.');
  assert.match(requests[0].systemInstruction.parts[0].text, /Xưng mình\/bạn/);
  assert.deepEqual(requests[1].contents.map(turn => turn.parts[0].text), ['Xin chào.']);
  assert.deepEqual(requests[2].contents.map(turn => turn.parts[0].text), [
    'Mình hỏi về lịch thứ Hai.', 'Chào bạn!', 'Thứ Ba thì sao?',
  ]);
  assert.deepEqual(sent, [
    [phone, 'Chào bạn!'], [otherPhone, 'Chào bạn!'], [phone, 'Chào bạn!'],
    [phone, 'Mình sẽ chuyển lại lời nhắn nhé.'],
  ]);
  assert.deepEqual(errors, ['HTTP 429']);
});

test('chờ theo số giây đã cấu hình và chỉ nhường khi tài khoản đã xem đúng tin mới nhất', async () => {
  let time = start;
  const timers = [];
  const sent = [];
  const generated = [];
  let yielded = 0;
  const otherPhone = '66812345678@s.whatsapp.net';
  const status = proto.WebMessageInfo.Status.READ;
  const handle = createAutoReply({
    ...readConfig({ FIXED_GEMINI_READ_WAIT_SECONDS: '20' }), now: () => time,
    pause: ms => new Promise(resolve => timers.push({ deadline: time + ms, resolve })),
    onDecision: (_contact, decision) => {
      if (decision === 'Bot đã nhường vì tin mới nhất được đánh dấu đã xem') yielded++;
    },
    async generateReply(text) {
      generated.push(text);
      return 'Phản hồi';
    },
  });
  const client = {
    isConnected: () => true,
    getPhoneJid: async () => phone,
    async deliver(jid) { sent.push(jid); },
  };
  const receive = (id, jid, options) => handle({
    type: 'notify', messages: [message(id, jid, { timestamp: time, ...options })],
  }, client);
  const read = (id, jid, fromMe = false) => handle.recordReadUpdates([{
    key: { id, remoteJid: jid, fromMe }, update: { status },
  }], client);
  async function advance(ms) {
    time += ms;
    for (const timer of timers.splice(0)) {
      if (timer.deadline <= time) timer.resolve();
      else timers.push(timer);
    }
    await new Promise(resolve => setImmediate(resolve));
  }

  await receive('first', phone);
  await read('first', lid);
  await advance(5000);
  await receive('latest', lid, { content: { conversation: 'Tin thứ hai' } });
  await receive('other', otherPhone);
  await read('latest', phone, true);
  await read('other', otherPhone);
  await advance(15_000);
  assert.deepEqual(generated, []);
  await advance(5000);
  assert.deepEqual(generated, ['Tin thứ hai']);
  assert.deepEqual(sent, [lid]);
  assert.equal(yielded, 1);

  await advance(60 * 60_000);
  await receive('next', phone);
  await read('next', lid);
  await advance(20_000);
  assert.equal(yielded, 2);
  assert.deepEqual(sent, [lid]);

  await receive('text-before-image', phone);
  await advance(3000);
  await handle({ type: 'notify', messages: [{
    ...message('latest-image', phone, { timestamp: time, content: { imageMessage: {} } }),
    status,
  }] }, client);
  await advance(17_000);
  assert.equal(yielded, 2);
  await advance(3000);
  assert.equal(yielded, 3);
  assert.deepEqual(sent, [lid]);
});

test('thời gian nghỉ của fixed tách biệt với Gemini và hỗ trợ tên biến cũ', () => {
  assert.equal(readConfig({}).readWaitSeconds, 15);
  assert.equal(readConfig({ REPLY_COOLDOWN_MINUTES: '2' }).cooldownMs, 120_000);
  assert.equal(readConfig({
    FIXED_COOLDOWN_MINUTES: '3', REPLY_COOLDOWN_MINUTES: '2',
  }).cooldownMs, 180_000);
  assert.equal(readConfig({
    BOT_REPLY_MODE: 'gemini', GEMINI_API_KEY: 'test-key',
    GEMINI_COOLDOWN_SECONDS: '7', FIXED_COOLDOWN_MINUTES: 'invalid',
  }).cooldownMs, 7000);
});

test('tên biến chung mới được ưu tiên và tên cũ vẫn dùng được', () => {
  const legacy = {
    REPLY_MODE: 'gemini', GEMINI_API_KEY: 'test-key',
    REPLY_TEXT: 'Câu mẫu', REPLY_ONLY_NUMBERS: '84912345678',
    REPLY_YIELD_ON_READ: 'false', REPLY_READ_WAIT_SECONDS: '20',
  };
  const current = {
    BOT_REPLY_MODE: 'gemini', GEMINI_API_KEY: 'test-key',
    FIXED_GEMINI_REPLY_TEXT: 'Câu mẫu', FIXED_GEMINI_ONLY_NUMBERS: '84912345678',
    FIXED_GEMINI_YIELD_ON_READ: 'false', FIXED_GEMINI_READ_WAIT_SECONDS: '20',
  };
  assert.deepEqual(readConfig(current), readConfig(legacy));
  assert.equal(readConfig({
    ...legacy, BOT_REPLY_MODE: 'fixed', FIXED_GEMINI_ONLY_NUMBERS: '',
  }).allowedNumbers.size, 0);
});

test('tin chủ tài khoản hủy lượt chờ và lượt Gemini trong cùng chat', async () => {
  let time = start;
  let releaseTimer;
  let releaseGemini;
  const sent = [];
  const decisions = [];
  const otherPhone = '66812345678@s.whatsapp.net';
  const handle = createAutoReply({
    ...readConfig({}), now: () => time,
    pause: () => new Promise(resolve => { releaseTimer = resolve; }),
    generateReply: () => new Promise(resolve => { releaseGemini = resolve; }),
    onDecision: (contact, reason) => decisions.push([contact, reason]),
  });
  const client = {
    isConnected: () => true,
    getPhoneJid: async () => phone,
    isBotMessage: id => id === 'bot-echo',
    async deliver(jid, text) { sent.push([jid, text]); },
  };
  const incoming = id => handle({ type: 'notify', messages: [
    message(id, phone, { timestamp: time }),
  ] }, client);
  const outgoing = (id, jid, timestamp = time) => handle({ type: 'append', messages: [
    message(id, jid, { fromMe: true, timestamp }),
  ] }, client);
  const flush = () => new Promise(resolve => setImmediate(resolve));

  await incoming('waiting');
  time += 1000;
  await outgoing('owner-while-waiting', lid);
  time += 14_000;
  releaseTimer();
  await flush();
  assert.equal(releaseGemini, undefined);

  await incoming('generating');
  await outgoing('wrong-chat', otherPhone);
  await outgoing('bot-echo', phone);
  await outgoing('older-owner-message', phone, start);
  time += 15_000;
  releaseTimer();
  await flush();
  assert.equal(typeof releaseGemini, 'function');
  await outgoing('owner-while-generating', lid);
  releaseGemini('Phản hồi đã hủy');
  await flush();
  assert.deepEqual(sent, []);
  assert.deepEqual(decisions.filter(([, reason]) => reason.includes('chủ tài khoản')), [
    ['84912345678', 'Bot đã nhường vì chủ tài khoản đã trả lời'],
    ['84912345678', 'Bot đã nhường vì chủ tài khoản đã trả lời'],
  ]);

  time += 1000;
  await incoming('new-after-owner');
  time += 15_000;
  releaseTimer();
  await flush();
  releaseGemini('Phản hồi mới');
  await flush();
  assert.deepEqual(sent, [[phone, 'Phản hồi mới']]);
});

test('chỉ chủ tài khoản điều khiển từng chat bằng tên cấu hình và xác nhận theo công tắc', async () => {
  let time = start;
  const delivered = [];
  const decisions = [];
  const saved = [];
  const pauses = new Map();
  const config = readConfig({ BOT_NAME: 'Mây', FIXED_GEMINI_YIELD_ON_READ: 'false' });
  const client = {
    isConnected: () => true,
    isBotMessage: id => id === 'bot-copy',
    async deliver(jid, text, options) { delivered.push({ jid, text, options }); },
  };
  const handle = createAutoReply({
    ...config, pauses, now: () => time,
    async savePauses() { saved.push([...pauses]); },
    onDecision: (_contact, reason) => decisions.push(reason),
  });
  function receive(handler, id, text, fromMe = true) {
    return handler({ type: fromMe ? 'append' : 'notify', messages: [
      message(id, phone, { fromMe, timestamp: time, content: { conversation: text } }),
    ] }, client);
  }

  await receive(handle, 'old-name', 'Fi ơi, tạm dừng');
  await receive(handle, 'bot-copy', 'Mây ơi, tạm dừng');
  await receive(handle, 'customer-command', 'Mây ơi, tạm dừng', false);
  assert.deepEqual(saved, []);
  assert.equal(delivered.length, 1);

  time += 1000;
  await receive(handle, 'pause', 'Mây ơi, tạm dừng hoạt động nhé');
  assert.deepEqual(saved.at(-1), [['84912345678', null]]);
  assert.equal(delivered.length, 1);
  await receive(handle, 'status', 'Mây ơi, trạng thái');
  assert.match(decisions.at(-1), /đang tạm dừng/);
  await receive(handle, 'intro', 'Mây ơi, giới thiệu nhé');
  assert.match(decisions.at(-1), /mình là Mây, trợ lý/);
  assert.equal(delivered.length, 1);
  await receive(handle, 'help', 'Mây ơi, trợ giúp');
  assert.match(decisions.at(-1), /Mây ơi, giới thiệu/);

  const restarted = createAutoReply({ ...config, pauses, now: () => time, commandReplyInChat: true });
  await receive(restarted, 'customer-while-paused', 'Tin trong lúc dừng', false);
  assert.equal(delivered.length, 1);
  await receive(restarted, 'public-intro', 'Mây ơi, giới thiệu');
  assert.match(delivered.at(-1).text, /mình là Mây, trợ lý/);
  assert.deepEqual(delivered.at(-1).options, { command: true });
  assert.equal(pauses.get('84912345678'), null);
  await receive(restarted, 'resume', 'Mây ơi, bật lại nhé');
  assert.deepEqual(delivered.at(-1), {
    jid: phone, text: 'Đã bật lại trả lời cho tin nhắn mới trong chat này.', options: { command: true },
  });
  await receive(restarted, 'timed-pause', 'May oi, tam dung 30 phut');
  assert.equal(pauses.get('84912345678'), time + 30 * 60_000);
  time += 30 * 60_000;
  await receive(restarted, 'customer-after-expiry', 'Tin sau khi tự bật lại', false);
  assert.equal(delivered.at(-1).text, config.reply);
});

test('Gemini chuyển mô hình sau lỗi 503 và thử lại mô hình chính sau 60 giây', async () => {
  let time = start;
  const config = readConfig({
    BOT_REPLY_MODE: 'gemini', GEMINI_API_KEY: 'fake-test-key', GEMINI_MODEL: 'gemini-4-hydrogen',
  });
  const requests = [];
  const switches = [];
  const generateReply = createGeminiReply(config.gemini, {
    now: () => time,
    onFallback: (model, error) => switches.push([model, error.status]),
    async fetchContent(url, options) {
      const model = new URL(url).pathname.split('/').pop().split(':')[0];
      requests.push({ model, body: options.body });
      if (requests.length === 1) return new Response('Unavailable', { status: 503 });
      return Response.json({ candidates: [{
        finishReason: 'STOP', content: { parts: [{ text: model }] },
      }] });
    },
  });

  assert.equal(await generateReply('Chào bạn', []), 'gemini-3.5-flash-lite');
  assert.equal(requests[0].body, requests[1].body);
  time += 59_000;
  assert.equal(await generateReply('Tin thứ hai', []), 'gemini-3.5-flash-lite');
  time += 1000;
  assert.equal(await generateReply('Tin thứ ba', []), 'gemini-4-hydrogen');
  assert.deepEqual(requests.map(request => request.model), [
    'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen',
  ]);
  assert.deepEqual(switches, [['gemini-3.5-flash-lite', 503]]);
});
