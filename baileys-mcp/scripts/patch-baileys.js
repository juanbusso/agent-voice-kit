import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function applyBaileysPatches(customRootDir) {
  const rootDir = customRootDir || path.resolve(__dirname, '..');

  const baileysDirs = [
    path.join(rootDir, 'node_modules', '@whiskeysockets', 'baileys'),
  ];

  // If pnpm virtual store exists, patch there too
  const pnpmDir = path.join(rootDir, 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmDir)) {
    const entries = fs.readdirSync(pnpmDir);
    for (const entry of entries) {
      if (entry.startsWith('@whiskeysockets+baileys@')) {
        baileysDirs.push(path.join(pnpmDir, entry, 'node_modules', '@whiskeysockets', 'baileys'));
      }
    }
  }

  let patchedAny = false;

  for (const dir of baileysDirs) {
    if (!fs.existsSync(dir)) continue;

  // 1. Patch decode-wa-message.js
  const decodeFile = path.join(dir, 'lib', 'Utils', 'decode-wa-message.js');
  if (fs.existsSync(decodeFile)) {
    let content = fs.readFileSync(decodeFile, 'utf-8');

    // Patch msgType for @bot and fallback unknown
    const targetElse = `    else if ((0, WABinary_1.isJidNewsletter)(from)) {
        msgType = 'newsletter';
        chatId = from;
        author = from;
    }
    else {
        throw new boom_1.Boom('Unknown message type', { data: stanza });
    }`;

    const replaceElse = `    else if ((0, WABinary_1.isJidNewsletter)(from)) {
        msgType = 'newsletter';
        chatId = from;
        author = from;
    }
    else if (from && (from.endsWith('@bot') || from.includes('@bot'))) {
        msgType = 'bot';
        chatId = from;
        author = from;
    }
    else {
        msgType = 'unknown';
        chatId = from;
        author = participant || from;
    }`;

    if (content.includes(targetElse)) {
      content = content.replace(targetElse, replaceElse);
      console.log(`[patch-baileys] Patched decode-wa-message.js msgType in ${dir}`);
    }

    // Patch msmsg case in decryptMessageNode
    const targetMsmsg = `                            case 'plaintext':
                                msgBuffer = content;
                                break;
                            default:
                                throw new Error(\`Unknown e2e type: \${e2eType}\`);`;

    const replaceMsmsg = `                            case 'plaintext':
                                msgBuffer = content;
                                break;
                            case 'msmsg':
                                return;
                            default:
                                throw new Error(\`Unknown e2e type: \${e2eType}\`);`;

    if (content.includes(targetMsmsg)) {
      content = content.replace(targetMsmsg, replaceMsmsg);
      console.log(`[patch-baileys] Patched decode-wa-message.js msmsg support in ${dir}`);
    }

    fs.writeFileSync(decodeFile, content, 'utf-8');
  }

  // 2. Patch messages-recv.js
  const recvFile = path.join(dir, 'lib', 'Socket', 'messages-recv.js');
  if (fs.existsSync(recvFile)) {
    let content = fs.readFileSync(recvFile, 'utf-8');

    const targetOffline = `            isProcessing = true;
            const promise = async () => {
                while (nodes.length && ws.isOpen) {
                    const { type, node } = nodes.shift();
                    const nodeProcessor = nodeProcessorMap.get(type);
                    if (!nodeProcessor) {
                        onUnexpectedError(new Error(\`unknown offline node type: \${type}\`), 'processing offline node');
                        continue;
                    }
                    await nodeProcessor(node);
                }
                isProcessing = false;
            };
            promise().catch(error => onUnexpectedError(error, 'processing offline nodes'));`;

    const replaceOffline = `            isProcessing = true;
            const promise = async () => {
                try {
                    while (nodes.length && ws.isOpen) {
                        const { type, node } = nodes.shift();
                        const nodeProcessor = nodeProcessorMap.get(type);
                        if (!nodeProcessor) {
                            onUnexpectedError(new Error(\`unknown offline node type: \${type}\`), 'processing offline node');
                            continue;
                        }
                        try {
                            await nodeProcessor(node);
                        }
                        catch (nodeErr) {
                            onUnexpectedError(nodeErr, 'processing offline node');
                        }
                    }
                }
                finally {
                    isProcessing = false;
                }
            };
            promise().catch(error => onUnexpectedError(error, 'processing offline nodes'));`;

    if (content.includes(targetOffline)) {
      content = content.replace(targetOffline, replaceOffline);
      console.log(`[patch-baileys] Patched messages-recv.js offlineNodeProcessor in ${dir}`);
    }

    const targetRetry = `                                const encNode = (0, WABinary_1.getBinaryNodeChild)(node, 'enc');
                                await sendRetryRequest(node, !encNode);`;

    const replaceRetry = `                                const encNode = (0, WABinary_1.getBinaryNodeChild)(node, 'enc');
                                const errStr = ((_a = msg === null || msg === void 0 ? void 0 : msg.messageStubParameters) === null || _a === void 0 ? void 0 : _a[0]) || '';
                                const isSessionErr = typeof errStr === 'string' && (errStr.includes('Session') || errStr.includes('Key used') || errStr.includes('MAC') || errStr.includes('counter'));
                                await sendRetryRequest(node, !encNode || isSessionErr);`;

    if (content.includes(targetRetry)) {
      content = content.replace(targetRetry, replaceRetry);
      console.log(`[patch-baileys] Patched messages-recv.js sendRetryRequest with PreKeys in ${dir}`);
    }

    fs.writeFileSync(recvFile, content, 'utf-8');
  }

  // 3. Patch messages-send.js for LID group participants & skip self
  const sendFile = path.join(dir, 'lib', 'Socket', 'messages-send.js');
  if (fs.existsSync(sendFile)) {
    let content = fs.readFileSync(sendFile, 'utf-8');

    const targetSend = `                const patched = await patchMessageBeforeSending(message, devices.map(d => (0, WABinary_1.jidEncode)(d.user, isLid ? 'lid' : 's.whatsapp.net', d.device)));
                const bytes = (0, Utils_1.encodeWAMessage)(patched);
                const { ciphertext, senderKeyDistributionMessage } = await signalRepository.encryptGroupMessage({
                    group: destinationJid,
                    data: bytes,
                    meId,
                });
                const senderKeyJids = [];
                // ensure a connection is established with every device
                for (const { user, device } of devices) {
                    const jid = (0, WABinary_1.jidEncode)(user, isLid ? 'lid' : 's.whatsapp.net', device);
                    if (!senderKeyMap[jid] || !!participant) {
                        senderKeyJids.push(jid);
                        // store that this person has had the sender keys sent to them
                        senderKeyMap[jid] = true;
                    }
                }`;

    const replaceSend = `                const isParticipantLid = (u) => {
                    if (isLid) return true;
                    if (participant && (0, WABinary_1.jidDecode)(participant.jid)?.user === u && participant.jid.endsWith('@lid')) return true;
                    if (!groupData?.participants) return false;
                    return groupData.participants.some(p => (p.id.startsWith(u) || (0, WABinary_1.jidDecode)(p.id)?.user === u) && p.id.endsWith('@lid'));
                };
                const patched = await patchMessageBeforeSending(message, devices.map(d => (0, WABinary_1.jidEncode)(d.user, isParticipantLid(d.user) ? 'lid' : 's.whatsapp.net', d.device)));
                const bytes = (0, Utils_1.encodeWAMessage)(patched);
                const { ciphertext, senderKeyDistributionMessage } = await signalRepository.encryptGroupMessage({
                    group: destinationJid,
                    data: bytes,
                    meId,
                });
                const senderKeyJids = [];
                // ensure a connection is established with every device
                const meUser = (0, WABinary_1.jidDecode)(meId)?.user;
                const meDevice = (0, WABinary_1.jidDecode)(meId)?.device;
                const meLidUser = authState.creds.me?.lid ? (0, WABinary_1.jidDecode)(authState.creds.me.lid)?.user : null;
                for (const { user, device } of devices) {
                    if ((user === meUser || user === meLidUser) && device === meDevice) {
                        continue;
                    }
                    const jid = (0, WABinary_1.jidEncode)(user, isParticipantLid(user) ? 'lid' : 's.whatsapp.net', device);
                    if (!senderKeyMap[jid] || !!participant) {
                        senderKeyJids.push(jid);
                        // store that this person has had the sender keys sent to them
                        senderKeyMap[jid] = true;
                    }
                }`;

    if (content.includes(targetSend)) {
      content = content.replace(targetSend, replaceSend);
      console.log(`[patch-baileys] Patched messages-send.js isParticipantLid in ${dir}`);
      fs.writeFileSync(sendFile, content, 'utf-8');
    }
  }

  // 4. Patch sender_key_record.js for Buffer serialized sender key state
  const senderRecordFile = path.join(dir, 'WASignalGroup', 'sender_key_record.js');
  if (fs.existsSync(senderRecordFile)) {
    let content = fs.readFileSync(senderRecordFile, 'utf-8');
    const target = "        const list = serialized;\n        for (let i = 0; i < list.length; i++) {\n          const structure = list[i];\n          this.senderKeyStates.push(\n            new SenderKeyState(null, null, null, null, null, null, structure)\n          );\n        }";
    const replace = `        let list = serialized;
        if (Buffer.isBuffer(list) || ArrayBuffer.isView(list) || (list && typeof list === 'object' && !Array.isArray(list) && list.data)) {
          try {
            const buf = Buffer.isBuffer(list) ? list : Buffer.from(list.data || list);
            const str = buf.toString('utf-8');
            if (str.startsWith('[') || str.startsWith('{')) {
              list = JSON.parse(str);
            }
          } catch {}
        }
        if (Array.isArray(list)) {
          for (let i = 0; i < list.length; i++) {
            const structure = list[i];
            this.senderKeyStates.push(
              new SenderKeyState(null, null, null, null, null, null, structure)
            );
          }
        }`;
    if (content.includes(target)) {
      content = content.replace(target, replace);
      fs.writeFileSync(senderRecordFile, content, 'utf-8');
      console.log(`[patch-baileys] Patched sender_key_record.js in ${dir}`);
      patchedAny = true;
    }
  }
}

  return patchedAny;
}

// Run directly from CLI (e.g. npm postinstall)
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  applyBaileysPatches();
  console.log('[patch-baileys] Completed successfully.');
}
