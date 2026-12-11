import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const failingUserIds = [
  // Agregá acá los LIDs o teléfonos con sesiones Signal corruptas a respaldar/limpiar
  // '12345678901234',
];

const failingGroups = [
  // '120363000000000000@g.us', // Ejemplo Grupo 1
  // '120363000000000001@g.us', // Ejemplo Grupo 2
  // '120363000000000002@g.us', // Ejemplo Grupo 3
];

const authDirs = [
  path.join(rootDir, 'auth_info'),
  path.join(rootDir, 'auth_info', 'secundaria')
];

let movedCount = 0;

for (const authDir of authDirs) {
  if (!fs.existsSync(authDir)) continue;

  const backupDir = path.join(authDir, '.corrupted_sessions_backup');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const files = fs.readdirSync(authDir);
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    if (file === 'creds.json') continue;

    let shouldMove = false;

    // Check user sessions
    for (const uid of failingUserIds) {
      if (file.startsWith(`session-${uid}`) || file.includes(`--${uid}--`)) {
        shouldMove = true;
        break;
      }
    }

    // Check group sender keys
    if (!shouldMove) {
      for (const gid of failingGroups) {
        const sanitizedGid = gid.replace(/:/g, '-');
        if (file.startsWith(`sender-key-${sanitizedGid}`)) {
          shouldMove = true;
          break;
        }
      }
    }

    if (shouldMove) {
      const src = path.join(authDir, file);
      const dest = path.join(backupDir, `${Date.now()}_${file}`);
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
      movedCount++;
      console.log(`[cleanup] Moved ${file} to backup`);
    }
  }
}

console.log(`[cleanup] Total corrupted session files moved to backup: ${movedCount}`);
