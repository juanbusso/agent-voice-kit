import path from 'node:path';
import { parseWhatsAppTxt } from './txtParser.js';
import { db } from '../db/database.js';

async function run() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(`
=== WhatsApp Chat Importer to SQLite (Deduplicated) ===

Uso:
  pnpm import:chat <ruta-al-archivo.txt> [opciones]

Opciones:
  --phone <numero>     Número o JID de WhatsApp (ej: 5491123456789)
  --name <nombre>      Nombre del contacto o chat
  --me <nombres>       Nombres que corresponden a "tú" separados por coma (ej: "Juan,Tú,You")

Ejemplo:
  pnpm import:chat ~/Downloads/Chat_de_WhatsApp_con_Carlos.txt --phone 5491198765432
    `);
    process.exit(0);
  }

  const filePath = path.resolve(process.cwd(), args[0]);

  let customPhone: string | undefined;
  let customName: string | undefined;
  let myNames: string[] | undefined;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--phone' && args[i + 1]) {
      customPhone = args[i + 1];
      i++;
    } else if (args[i] === '--name' && args[i + 1]) {
      customName = args[i + 1];
      i++;
    } else if (args[i] === '--me' && args[i + 1]) {
      myNames = args[i + 1].split(',').map((s) => s.trim());
      i++;
    }
  }

  console.log(`[Import] Leyendo archivo: ${filePath}`);

  const parsed = parseWhatsAppTxt({
    filePath,
    chatName: customName,
    targetJid: customPhone ? `${customPhone.replace(/\D/g, '')}@s.whatsapp.net` : undefined,
    myNames,
  });

  console.log(`[Import] Encontrados ${parsed.totalParsed} mensajes en el archivo para "${parsed.chatName}"`);

  if (parsed.messages.length === 0) {
    console.log('No se encontraron mensajes válidos para importar.');
    process.exit(0);
  }

  console.log('[Import] Verificando duplicados y guardando en SQLite (data/whatsapp.sqlite)...');

  // Register contact
  db.upsertContact(parsed.targetJid, parsed.chatName, parsed.chatName);

  // Batch insert with deduplication against live Baileys messages
  const result = db.importMessagesDeduplicated(parsed.messages);

  const stats = db.getStats();

  console.log('✅ ¡Importación completada!');
  console.log(`- Mensajes nuevos insertados: ${result.inserted}`);
  console.log(`- Mensajes duplicados/omitidos: ${result.skipped}`);
  console.log(`- Total de mensajes en SQLite: ${stats.totalMessages.toLocaleString()}`);
  console.log(`- Total de chats en SQLite: ${stats.totalChats}`);
  console.log(`- Tamaño de la base de datos: ${(stats.dbSizeBytes / (1024 * 1024)).toFixed(2)} MB`);

  db.close();
}

run().catch((err) => {
  console.error('Error importando chat:', err);
  process.exit(1);
});
