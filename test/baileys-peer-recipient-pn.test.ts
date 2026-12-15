// Cobre patches/baileys+*.patch: sem peer_recipient_pn num envio para @lid, o celular da
// loja mostra o contato como "Usuário desconhecido".
// Rodar: npm run test:baileys-patch
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import makeWASocket, { decodeBinaryNode, initAuthCreds, proto } from 'baileys';
import NodeCache from 'node-cache';
import P from 'pino';
import { WebSocketServer } from 'ws';

const LID = '111222333@lid';
const PN = '5511999990000@s.whatsapp.net';
const ME_PN = '5511888880000:7@s.whatsapp.net';
const ME_LID = '999888777:7@lid';

let server: WebSocketServer;
let sock: any;
let getPNForLID: (lid: string) => Promise<string | null>;
const frames: Buffer[] = [];

before(async () => {
  server = new WebSocketServer({ port: 0 });
  const creds = initAuthCreds();
  creds.me = { id: ME_PN, lid: ME_LID };
  creds.account = { details: Buffer.alloc(1), accountSignature: Buffer.alloc(1), deviceSignature: Buffer.alloc(1) };

  const userDevicesCache = new NodeCache({ useClones: false });
  for (const user of ['111222333', '999888777', '5511999990000', '5511888880000']) {
    userDevicesCache.set(user, [{ user, device: 0 }]);
  }

  sock = makeWASocket({
    waWebSocketUrl: `ws://127.0.0.1:${(server.address() as any).port}`,
    logger: P({ level: 'silent' }) as any,
    auth: { creds, keys: { get: async () => ({}), set: async () => undefined } as any },
    userDevicesCache: userDevicesCache as any,
    makeSignalRepository: () =>
      ({
        validateSession: async () => ({ exists: true }),
        encryptMessage: async () => ({ type: 'msg', ciphertext: Buffer.from('x') }),
        jidToSignalProtocolAddress: (jid: string) => jid,
        lidMapping: { getPNForLID: (lid: string) => getPNForLID(lid), getLIDForPN: async () => null },
      }) as any,
  });
  await new Promise<void>((resolve) => sock.ws.on('open', resolve));
  // Antes do handshake terminar o frame sai sem criptografia, então dá para ler a stanza.
  sock.ws.socket.send = (data: Buffer, cb: () => void) => {
    frames.push(data);
    cb();
  };
});

after(() => {
  sock?.ws?.socket?.terminate();
  server?.close();
  setImmediate(() => process.exit());
});

async function send(jid: string, opts = {}) {
  frames.length = 0;
  await sock.relayMessage(jid, proto.Message.fromObject({ conversation: 'oi' }), { messageId: 'ID1', ...opts });
  for (const frame of frames) {
    // [cabeçalho só no 1º frame] + 3 bytes de tamanho + stanza
    const start = frame.subarray(0, 2).toString() === 'WA' ? 7 : 3;
    const node = await decodeBinaryNode(frame.subarray(start));
    if (node.tag === 'message') return node.attrs;
  }
  assert.fail('nenhuma stanza <message> enviada');
}

test('envio para @lid leva o telefone, sem o número do aparelho', async () => {
  getPNForLID = async () => '5511999990000:0@s.whatsapp.net';
  const attrs = await send(LID);
  assert.equal(attrs.to, LID);
  assert.equal(attrs.peer_recipient_pn, PN);
});

test('sem telefone conhecido, envia sem o atributo', async () => {
  getPNForLID = async () => null;
  const attrs = await send(LID);
  assert.equal(attrs.to, LID);
  assert.equal('peer_recipient_pn' in attrs, false);
});

test('telefone inválido não impede o envio', async () => {
  getPNForLID = async () => 'lixo';
  assert.equal('peer_recipient_pn' in (await send(LID)), false);
});

test('erro na busca não impede o envio', async () => {
  getPNForLID = async () => {
    throw new Error('banco fora');
  };
  assert.equal('peer_recipient_pn' in (await send(LID)), false);
});

test('envio pelo número não muda', async () => {
  getPNForLID = async () => assert.fail('não deveria buscar');
  const attrs = await send(PN);
  assert.equal(attrs.to, PN);
  assert.equal('peer_recipient_pn' in attrs, false);
});

test('reenvio: telefone só para aparelho da própria conta', async () => {
  getPNForLID = async () => '5511999990000:0@s.whatsapp.net';
  for (const own of ['5511888880000:3@s.whatsapp.net', '999888777:3@lid']) {
    assert.equal((await send(LID, { participant: { jid: own, count: 1 } })).peer_recipient_pn, PN);
  }
  const other = await send(LID, { participant: { jid: '111222333:3@lid', count: 1 } });
  assert.equal('peer_recipient_pn' in other, false);
});
