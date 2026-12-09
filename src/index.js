import { createHmac, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import makeWASocket, { DisconnectReason, generateMessageIDV2, useMultiFileAuthState } from 'baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { createAutoReply, readConfig } from './autoreply.js';
import { createGeminiReply } from './gemini.js';
import { openPauseStore } from './owner-commands.js';

const args = process.argv.slice(2);
const send = args.length === 1 && args[0] === '--send';
const pair = args.length === 1 && args[0] === '--pair';
if (args.length && !send && !pair) {
  console.error('Cách chạy: npm start, npm start -- --pair hoặc npm start -- --send');
  process.exit(1);
}

let config;
try {
  config = readConfig(process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const sessionDir = resolve('.whatsapp-session');
const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
let pauseStore;
try {
  pauseStore = await openPauseStore(resolve(sessionDir, 'bot-pauses.json'));
} catch {
  console.error('Không đọc được trạng thái tạm dừng trong .whatsapp-session/bot-pauses.json.');
  process.exit(1);
}
let phoneNumber;
if (pair && !state.creds.account) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const input = await prompt.question('Số WhatsApp có mã quốc gia (ví dụ +84912345678): ');
    phoneNumber = input.trim().replace(/^\+/, '').replace(/[\s()-]/g, '');
  } finally {
    prompt.close();
  }
  if (!/^[1-9]\d{6,14}$/.test(phoneNumber)) {
    console.error('Hãy nhập số WhatsApp theo định dạng quốc tế, gồm mã quốc gia.');
    process.exit(1);
  }
}

console.log(send ? 'Chế độ gửi thật.' : 'Chế độ thử. Bot chỉ in câu trả lời dự kiến.');
if (config.gemini) console.log(`Đang dùng Gemini (${config.gemini.model}).`);
if (config.yieldOnRead) {
  console.log(`Bot sẽ chờ ${config.readWaitSeconds} giây và nhường khi cậu đã xem tin mới nhất.`);
}
console.log(`Gọi “${config.botName} ơi, trợ giúp” trong chat để xem lệnh. Xác nhận ${config.commandReplyInChat ? 'hiện trong chat và terminal' : 'chỉ hiện trong terminal'}.`);
console.log('Đang kết nối WhatsApp…');

const logKey = randomBytes(32);
const botMessageIds = new Map();
const handleMessages = createAutoReply({
  ...config,
  pauses: pauseStore.pauses,
  savePauses: pauseStore.save,
  generateReply: config.gemini ? createGeminiReply(config.gemini, {
    onFallback(model, error) {
      const reason = error.status ? `HTTP ${error.status}` : 'hết thời gian chờ';
      console.log(`Mô hình Gemini chính tạm thời lỗi (${reason}). Dùng ${model} trong 60 giây.`);
    },
  }) : undefined,
  onGenerateError(error) {
    const status = /^HTTP \d{3}$/.test(error?.message) ? ` (${error.message})` : '';
    console.error(`Gemini chưa tạo được câu trả lời${status}. Bot dùng câu trả lời dự phòng.`);
  },
  onDecision(contact, decision) {
    const chat = createHmac('sha256', logKey).update(contact).digest('hex').slice(0, 12);
    console.log(`[${new Date().toISOString()}] [chat ${chat}] ${decision}`);
  },
  onProcessingError() {
    console.error('Không xử lý được phản hồi đang chờ.');
  },
});
const logger = pino({ level: 'silent' });
const terminalReasons = new Set([
  DisconnectReason.loggedOut, DisconnectReason.badSession, DisconnectReason.connectionReplaced,
  DisconnectReason.forbidden, DisconnectReason.multideviceMismatch,
]);
let socket;
let reconnectTimer;
let retryDelay = 1000;
let stopping = false;
let credentialWrite = Promise.resolve();

async function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  clearTimeout(reconnectTimer);
  await socket?.end(undefined);
  await Promise.all([credentialWrite, pauseStore.flush()]);
}

function connect() {
  const client = makeWASocket({
    auth: state,
    logger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  });
  socket = client;
  let ready = false;
  let pairingRequested = false;

  client.ev.on('creds.update', () => {
    // Requesting a code fills in a phone JID before pairing is confirmed.
    if (!state.creds.account) return;
    credentialWrite = credentialWrite.then(saveCreds).catch(() => {
      console.error('Lỗi lưu phiên WhatsApp. Hãy kiểm tra quyền ghi vào .whatsapp-session.');
      if (!stopping) void stop(1);
    });
  });

  client.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (stopping) return;
    if (qr) {
      if (!phoneNumber) {
        console.log('Mở WhatsApp → Thiết bị đã liên kết → Liên kết thiết bị rồi quét mã dưới đây.');
        qrcode.generate(qr, { small: true });
      } else if (!pairingRequested) {
        pairingRequested = true;
        void client.requestPairingCode(phoneNumber).then(code => {
          if (stopping || socket !== client) return;
          console.log(`Mã liên kết: ${code.slice(0, 4)}-${code.slice(4)}`);
          console.log('Trên điện thoại, mở WhatsApp → Thiết bị đã liên kết → Liên kết thiết bị → Liên kết bằng số điện thoại rồi nhập mã.');
        }).catch(() => {
          if (stopping) return;
          console.error('Không tạo được mã liên kết. Hãy chạy lại npm.cmd start -- --pair.');
          void stop(1);
        });
      }
    }
    if (connection === 'open') {
      ready = true;
      retryDelay = 1000;
      console.log('Đã kết nối. Bot đang chờ tin nhắn riêng mới.');
    }
    if (connection !== 'close') return;

    ready = false;
    const code = lastDisconnect?.error?.output?.statusCode;
    if (pairingRequested && !state.creds.account) {
      console.error('Kết nối đã đóng trước khi liên kết xong. Hãy chạy lại npm.cmd start -- --pair để lấy mã mới.');
      void stop(1);
      return;
    }
    if (terminalReasons.has(code)) {
      console.error(`Phiên WhatsApp đã đóng (${code}). Xem hướng dẫn kết nối lại trong README.`);
      void stop(1);
      return;
    }

    const delay = code === DisconnectReason.restartRequired ? 0 : retryDelay;
    if (delay) {
      console.log(`Mất kết nối. Sẽ thử lại sau ${delay / 1000} giây.`);
      retryDelay = Math.min(retryDelay * 2, 60_000);
    }
    reconnectTimer = setTimeout(async () => {
      await credentialWrite;
      if (!stopping) connect();
    }, delay);
  });

  const replyClient = {
    getPhoneJid: jid => client.signalRepository.lidMapping.getPNForLID(jid),
    isConnected: () => ready && !stopping && socket === client,
    isBotMessage: id => (botMessageIds.get(id) ?? 0) > Date.now(),
    async deliver(jid, text, { command = false } = {}) {
      if (!send) {
        if (!command) console.log(`Phản hồi dự kiến: ${text}`);
        return 'preview';
      }
      const now = Date.now();
      for (const [id, expires] of botMessageIds) if (expires <= now) botMessageIds.delete(id);
      const messageId = generateMessageIDV2(client.user?.id);
      botMessageIds.set(messageId, now + 5 * 60_000);
      try {
        await client.sendMessage(jid, { text, linkPreview: null }, { messageId });
      } catch {
        if (!command) {
          console.error('Gửi lỗi hoặc chưa xác nhận được. Bot sẽ chờ hết thời gian nghỉ trước khi trả lời lại cuộc trò chuyện này.');
        }
        return false;
      }
    },
  };
  client.ev.on('messages.upsert', event => {
    void handleMessages(event, replyClient).catch(() => console.error('Không xử lý được một lô tin nhắn đến.'));
  });
  if (config.yieldOnRead) {
    client.ev.on('messages.update', updates => {
      void handleMessages.recordReadUpdates(updates, replyClient)
        .catch(() => console.error('Không xử lý được cập nhật đã xem.'));
    });
  }
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
connect();
