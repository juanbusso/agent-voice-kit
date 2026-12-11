import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { db } from '../db/database.js';
import { CONFIG } from '../config/env.js';
import { TtsService } from './tts.service.js';
import { PresenceService } from './presence.service.js';
import { LiveProgressService } from './liveProgress.service.js';
import { AntigravityService } from './antigravity.service.js';
import { sessionManager } from '../baileys/sessionManager.js';
import type { StoredMessage } from '../baileys/types.js';

export interface CommandResult {
  handled: boolean;
  promptText?: string;
}

export class CommandService {
  /**
   * Evaluates if an incoming WhatsApp group message is a slash command or side instruction (e.g. /btw).
   */
  public static async processMessage(
    client: any,
    stored: StoredMessage,
    promptText: string
  ): Promise<CommandResult> {
    const trimmed = promptText.trim();
    const isSlash = trimmed.startsWith('/');
    const isBtw = /^\/?btw[:\s]/i.test(trimmed);

    // If it's a /btw command or prefix
    if (isBtw) {
      const query = trimmed.replace(/^\/?btw[:\s]*/i, '').trim();
      const transformed = `[Instrucción lateral / By The Way: El usuario te envía esta consulta o aclaración lateral al pasar mientras continuás con tu tarea principal. Respondé o incorporá esta nota sin perder el hilo ni reiniciar la tarea que estés ejecutando].\n\n${query || '¿En qué estado estás?'}`;
      return { handled: false, promptText: transformed };
    }

    if (!isSlash) {
      return { handled: false, promptText };
    }

    const [rawCmd, ...args] = trimmed.slice(1).split(/\s+/);
    const cmd = (rawCmd || '').toLowerCase();
    const argStr = args.join(' ').trim();

    const groupJid = stored.remoteJid;
    const link = db.getAntigravityLink(groupJid);
    const conversationId = link?.conversationId || CONFIG.ANTIGRAVITY_CONVERSATION_ID || '';

    // Asegurar que las respuestas a comandos siempre salgan por la cuenta designada del chat (secundaria), nunca por la personal (default)
    const designatedAccount = link?.senderAccount || 'secundaria';
    try {
      const designatedClient = sessionManager.getSession(designatedAccount);
      if (designatedClient) {
        client = designatedClient;
      }
    } catch {}

    switch (cmd) {
      case 'help':
      case 'comandos':
      case 'ayuda': {
        const helpText = `🤖 *Comandos Disponibles de Antigravity*

• \`/status\` — Estado del sistema, presencia, latencia y tareas activas
• \`/live\` o \`/track\` — Activa tarjeta de seguimiento en vivo de la tarea en curso
• \`/cancel\` o \`/stop\` (o reacción 🛑) — Cancela la tarea en curso y detiene el agente
• \`/proyectos\` — Lista todos los proyectos configurados en Antigravity
• \`/conversaciones\` — Lista las conversaciones recientes y su estado
• \`/switch <proyecto|id>\` — Cambia la conversación vinculada a este chat
• \`/tasks\` o \`/crons\` [convId] — Consulta crons, timers y tareas de fondo
• \`/voice [nombre]\` — Consulta o cambia la voz activa (ej: \`/voice kore\`, \`/voice whisper\`)
• \`/voices\` — Catálogo de todas las voces disponibles
• \`/audio <texto>\` — Sintetiza y envía una nota de voz directamente sin consultar al LLM
• \`/pause\` — Detiene los indicadores de presencia
• \`/reset\` o \`/new\` — Inicia una nueva conversación limpia en Antigravity
• \`/btw <texto>\` — Consulta o aclaración lateral sin desviar la tarea principal
• \`/ping\` — Prueba rápida de respuesta del puente`;
        await client.sendText(groupJid, helpText);
        return { handled: true };
      }

      case 'live':
      case 'track': {
        const info = AntigravityService.getConversationTasks(conversationId);
        if (!info.exists) {
          await client.sendText(groupJid, `⚠️ No se encontró la conversación activa: \`${conversationId}\``);
          return { handled: true };
        }

        if (LiveProgressService.getActiveTracker(conversationId)) {
          await client.sendText(groupJid, `⚡ El seguimiento en vivo ya está activo para este chat.`);
          return { handled: true };
        }

        await LiveProgressService.startTracking({
          conversationId,
          targetJid: groupJid,
          account: link?.senderAccount || client.sessionId,
          initialAction: info.currentAction || (info.isCurrentlyBusy ? 'Procesando tarea...' : 'En reposo'),
        });
        return { handled: true };
      }

      case 'ping': {
        await client.sendText(groupJid, '🏓 *Pong!* El puente de Baileys MCP y la sesión de Antigravity están activos y conectados.');
        return { handled: true };
      }

      case 'status':
      case 'estado': {
        const status = client.getStatus();
        const activePresences = PresenceService.getActivePresences();
        const presenceInfo = activePresences.length > 0
          ? activePresences.map(p => `• ${p.targetJid}: *${p.presence}* (${p.elapsedSec}s activo)`).join('\n')
          : 'En reposo (sin actividad)';

        let tasksLine = '• *Tareas de fondo*: Sin datos en disco';
        try {
          const taskSummary = AntigravityService.getConversationTasks(conversationId);
          if (taskSummary.exists) {
            const busyStr = taskSummary.isCurrentlyBusy
              ? `⚡ En curso (${taskSummary.currentAction || 'procesando'})`
              : '🟢 En reposo';
            tasksLine = `• *Tareas de fondo*: ${taskSummary.activeCronsCount} crons activos (de ${taskSummary.cronsCount}), ${taskSummary.activeTimersCount} timers activos\n• *Estado LLM*: ${busyStr}`;
          }
        } catch {}

        const msg = `📊 *Estado del Sistema Antigravity & Baileys*

• *WhatsApp*: ${status.isConnected ? '✅ Conectado' : '⚠️ Desconectado'} (${client.sessionId})
• *Chat / Grupo*: ${link?.groupName || groupJid}
• *Conversación Activa*: \`${conversationId.slice(0, 8)}...\` (\`${conversationId}\`)
• *Voz Predeterminada*: \`${TtsService.getDefaultVoice()}\`
• *Presencia en Tiempo Real*:
${presenceInfo}
${tasksLine}
• *Bridge Daemon*: \`${CONFIG.ANTIGRAVITY_BRIDGE_URL}\``;

        await client.sendText(groupJid, msg);
        return { handled: true };
      }

      case 'tasks':
      case 'crons':
      case 'cron':
      case 'tareas': {
        const targetConvId = argStr ? argStr.trim() : conversationId;
        const info = AntigravityService.getConversationTasks(targetConvId);

        if (!info.exists) {
          await client.sendText(
            groupJid,
            `⚠️ No se encontró la carpeta de Antigravity para la conversación:\n\`${targetConvId}\``
          );
          return { handled: true };
        }

        const busyStr = info.isCurrentlyBusy
          ? `⚡ *En ejecución activa* (${info.currentAction || 'Procesando paso...'})`
          : '🟢 *En reposo* (A la espera de mensajes)';

        let msg = `⏱️ *Tareas y Crons de Antigravity*\n\n`;
        msg += `• *Conversación*: \`${info.conversationId.slice(0, 8)}...\` (\`${info.conversationId}\`)\n`;
        msg += `• *Estado del Agente*: ${busyStr}\n`;
        if (info.lastStepIndex !== undefined) {
          msg += `• *Último Paso*: #${info.lastStepIndex} (${info.lastStepTimestamp ? new Date(info.lastStepTimestamp).toLocaleTimeString() : 'n/a'})\n`;
        }
        if (info.hasServerRestartNotice) {
          msg += `• *Aviso*: ⚠️ Reinicio de servidor detectado (${info.lastServerRestartTimestamp || 'reciente'})\n`;
        }

        msg += `\n📊 *Resumen de Tareas*:\n`;
        msg += `• *Crons*: ${info.activeCronsCount} activos / ${info.cronsCount} total\n`;
        msg += `• *Timers*: ${info.activeTimersCount} activos / ${info.timersCount} total\n`;
        msg += `• *Comandos*: ${info.commandsCount} registrados\n`;

        const crons = info.tasks.filter((t) => t.type === 'cron');
        if (crons.length > 0) {
          msg += `\n📅 *Crons Programados*:\n`;
          for (const c of crons) {
            const icon =
              c.status === 'active'
                ? '🟢'
                : c.status === 'stopped_by_restart'
                ? '⏸️'
                : '🛑';
            const statusLabel =
              c.status === 'active'
                ? 'Activo'
                : c.status === 'stopped_by_restart'
                ? 'Pausado por reinicio de Antigravity'
                : 'Cancelado';

            msg += `${icon} *${c.taskId}*: \`${c.cronExpression || 'n/a'}\`\n`;
            msg += `  • Estado: *${statusLabel}*\n`;
            msg += `  • Disparos: ${c.iterations || 0}\n`;
            if (c.lastTriggeredAt) {
              msg += `  • Último: ${new Date(c.lastTriggeredAt).toLocaleTimeString()}\n`;
            }
            if (c.nextFireTime) {
              msg += `  • Próximo: ${new Date(c.nextFireTime).toLocaleTimeString()}\n`;
            }
            if (c.prompt) {
              const snippet = c.prompt.slice(0, 80).replace(/\n/g, ' ');
              msg += `  • Prompt: _"${snippet}..."_\n`;
            }
          }
        }

        const timers = info.tasks.filter((t) => t.type === 'timer' && t.status === 'active');
        if (timers.length > 0) {
          msg += `\n⏳ *Timers Activos*:\n`;
          for (const tm of timers) {
            msg += `• *${tm.taskId}*: Dispara a las ${tm.expectedFireAt || 'n/a'}\n`;
            if (tm.prompt) msg += `  _${tm.prompt.slice(0, 60)}_\n`;
          }
        }

        await client.sendText(groupJid, msg);
        return { handled: true };
      }

      case 'voice':
      case 'voz': {
        if (!argStr) {
          const current = TtsService.getDefaultVoice();
          const voiceMsg = `🎙️ *Voz Activa de WhatsApp*: \`${current}\`

Para cambiarla enviá:
• \`/voice aoede\` (Gemini 2.5 Flash femenina expresiva)
• \`/voice kore\` (Gemini femenina suave/calma)
• \`/voice fenrir\` (Gemini masculina profunda)
• \`/voice puck\` (Gemini masculina enérgica)
• \`/voice charon\` (Gemini masculina serena)
• \`/voice whisper\` (Gemini modo susurro nativo)
• \`/voice elevenlabs\` (ElevenLabs Multilingual v2)
• \`/voice mateo\` (Microsoft Edge Neural Rioplatense)

Escribí \`/voices\` para ver la lista completa.`;
          await client.sendText(groupJid, voiceMsg);
          return { handled: true };
        }

        const voiceMap: Record<string, string> = {
          aoede: 'gemini:Aoede',
          kore: 'gemini:Kore',
          fenrir: 'gemini:Fenrir',
          puck: 'gemini:Puck',
          charon: 'gemini:Charon',
          whisper: 'gemini:Aoede:whisper',
          susurro: 'gemini:Aoede:whisper',
          elevenlabs: 'elevenlabs',
          eleven: 'elevenlabs',
          mateo: 'es-UY-MateoNeural',
          tomas: 'es-AR-TomasNeural',
          elena: 'es-AR-ElenaNeural',
        };

        const targetVoice = voiceMap[argStr.toLowerCase()] || (argStr.includes(':') ? argStr : `gemini:${argStr}`);
        TtsService.setDefaultVoice(targetVoice);

        await client.sendText(groupJid, `✅ Voz predeterminada cambiada a: *${targetVoice}*.\nEnviando muestra de audio...`);

        // Send a voice sample with the new voice
        try {
          const isWhisper = targetVoice.includes('whisper');
          const sampleText = isWhisper
            ? '[Susurrando] Hola Juan, a partir de ahora te voy a hablar en un susurro cuando me pidas audios.'
            : 'Hola Juan, a partir de ahora te voy a hablar con esta voz.';
          await client.sendVoiceNote(groupJid, sampleText, targetVoice);
        } catch (err: any) {
          console.warn('[CommandService] Error generating sample voice note:', err.message);
        }
        return { handled: true };
      }

      case 'voices':
      case 'voces': {
        const listMsg = `🎙️ *Catálogo de Voces para Notas de Voz*

*Google Gemini 2.5 Flash Native (Sin costo)*:
• \`aoede\` — Femenina expresiva, clara y natural (Predeterminada)
• \`kore\` — Femenina suave, calmada y profesional
• \`fenrir\` — Masculina profunda y con autoridad
• \`puck\` — Masculina vivaz y enérgica
• \`charon\` — Masculina serena y reflexiva
• \`whisper\` — Modo susurro acústico confidencial

*ElevenLabs*:
• \`elevenlabs\` — Modelo Multilingual v2 ultra realista

*Microsoft Edge Neural*:
• \`mateo\` — Acento rioplatense (Uruguay / Argentina)
• \`tomas\` / \`elena\` — Acento argentino

*Cómo usar*: Enviá \`/voice <nombre>\` (ej: \`/voice kore\`).`;
        await client.sendText(groupJid, listMsg);
        return { handled: true };
      }

      case 'pause': {
        PresenceService.stopPresence(groupJid, true);
        PresenceService.stopByConversationId(conversationId);
        await client.sendText(groupJid, '⏸️ *Presencia detenida*. Los indicadores de "escribiendo..." y "grabando audio..." han sido apagados.');
        return { handled: true };
      }

      case 'cancel':
      case 'cancelar':
      case 'stop':
      case 'detener':
      case 'abort': {
        PresenceService.stopPresence(groupJid, true);
        PresenceService.stopByConversationId(conversationId);
        LiveProgressService.stopTracking(conversationId, true, '🛑 *Tarea cancelada por el usuario.*');

        // Disparar cancelación HTTP al bridge daemon
        try {
          await fetch(`${CONFIG.ANTIGRAVITY_BRIDGE_URL}/v1/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              conversationId,
              channelId: `whatsapp-group-${groupJid}`,
            }),
          });
        } catch (bridgeErr: any) {
          console.warn(`[CommandService] Error notifying bridge cancel: ${bridgeErr.message}`);
        }

        // Reaccionar con 🛑 en WhatsApp si es posible
        try {
          const participantJid = (stored as any).key?.participant || (stored.fromMe ? client.sock?.user?.id : undefined);
          await client.sendReaction(groupJid, stored.id, '🛑', participantJid);
        } catch {}

        await client.sendText(
          groupJid,
          `🛑 *Ejecución cancelada:* Se interrumpió el proceso en curso y se liberó la cola para la conversación \`${conversationId.slice(0, 8)}...\`.`
        );
        return { handled: true };
      }

      case 'proyectos':
      case 'projects': {
        const projects = AntigravityService.listProjects();
        if (projects.length === 0) {
          await client.sendText(groupJid, 'ℹ️ No se encontraron proyectos configurados en Antigravity.');
          return { handled: true };
        }

        let msg = `📂 *Proyectos de Antigravity Disponibles* (${projects.length})\n\n`;
        for (const p of projects) {
          const folderSnippet = p.folders.length > 0
            ? p.folders.map(f => `\`${path.basename(f)}\``).join(', ')
            : 'Sin carpeta asignada';
          msg += `🔹 *${p.name}*\n`;
          msg += `   └ *ID:* \`${p.id}\`\n`;
          msg += `   └ *Carpetas:* ${folderSnippet}\n`;
          msg += `   └ *Reglas:* ${p.allowCount} permitidas, ${p.denyCount} bloqueadas\n\n`;
        }
        msg += `💡 *Tip:* Usá \`/switch <nombre o ID>\` para vincular este chat a un proyecto.`;
        await client.sendText(groupJid, msg);
        return { handled: true };
      }

      case 'conversaciones':
      case 'chats':
      case 'hilos': {
        const convs = AntigravityService.listRecentConversations(8);
        if (convs.length === 0) {
          await client.sendText(groupJid, 'ℹ️ No se encontraron conversaciones recientes en disco.');
          return { handled: true };
        }

        let msg = `💬 *Conversaciones Recientes de Antigravity*\n\n`;
        for (const c of convs) {
          const isCurrent = c.conversationId === conversationId;
          const statusIcon = c.isBusy ? '⚡ *En ejecución*' : '🟢 En reposo';
          const pinIcon = isCurrent ? '📌 *[ACTUAL]* ' : '';

          msg += `${pinIcon}🔹 *${c.title}*\n`;
          msg += `   └ *Proyecto:* ${c.projectName}\n`;
          msg += `   └ *ID:* \`${c.conversationId.slice(0, 8)}...\`\n`;
          msg += `   └ *Estado:* ${statusIcon}\n`;
          msg += `   └ *Última actividad:* ${c.lastActiveFormatted} hs\n\n`;
        }
        msg += `💡 *Tip:* Podés cambiar a cualquiera con \`/switch <ID>\`.`;
        await client.sendText(groupJid, msg);
        return { handled: true };
      }

      case 'switch':
      case 'cambiar': {
        if (!argStr) {
          await client.sendText(
            groupJid,
            '⚠️ *Uso:* `/switch <nombre_de_proyecto o ID_de_conversacion>`\nEjemplos:\n• `/switch my-project`\n• `/switch 00000000`'
          );
          return { handled: true };
        }

        // 1. Check if argument matches a conversation ID
        if (/^[a-f0-9-]{6,36}$/i.test(argStr)) {
          const convs = AntigravityService.listRecentConversations(20);
          const foundConv = convs.find(c => c.conversationId.toLowerCase().startsWith(argStr.toLowerCase()));
          if (foundConv) {
            db.saveAntigravityLink({
              groupJid,
              groupName: link?.groupName || groupJid,
              conversationId: foundConv.conversationId,
              senderAccount: link?.senderAccount || 'secundaria',
              isActive: true,
            });
            await client.sendText(
              groupJid,
              `✅ *Chat vinculado a la conversación:*\n• *Título:* ${foundConv.title}\n• *Proyecto:* ${foundConv.projectName}\n• *ID:* \`${foundConv.conversationId}\``
            );
            return { handled: true };
          }
        }

        // 2. Check if argument matches a project name or ID
        const projects = AntigravityService.listProjects();
        const foundProj = projects.find(
          p => p.name.toLowerCase().includes(argStr.toLowerCase()) || p.id.toLowerCase().startsWith(argStr.toLowerCase())
        );

        if (foundProj) {
          await client.sendText(groupJid, `⏳ Vinculando conversación en el proyecto *${foundProj.name}*...`);
          try {
            const created = await AntigravityService.createConversation({
              projectId: foundProj.id,
              prompt: `Hola, esta conversación está vinculada al grupo de WhatsApp "${link?.groupName || groupJid}" para el proyecto ${foundProj.name}.`,
              title: `[${foundProj.name}] ${link?.groupName || 'WhatsApp'}`,
              linkChatJid: groupJid,
              linkChatName: link?.groupName || groupJid,
              senderAccount: link?.senderAccount || 'secundaria',
            });

            await client.sendText(
              groupJid,
              `✅ *Proyecto vinculado exitosamente:*\n• *Proyecto:* ${foundProj.name}\n• *Nueva Conversación:* \`${created.conversationId}\`\n• *Carpetas:* ${foundProj.folders.map(f => path.basename(f)).join(', ') || 'Default'}`
            );
          } catch (err: any) {
            await client.sendText(groupJid, `⚠️ Error creando conversación en *${foundProj.name}*: ${err.message}`);
          }
          return { handled: true };
        }

        await client.sendText(groupJid, `⚠️ No se encontró ningún proyecto ni conversación que coincida con "${argStr}". Usá \`/proyectos\` o \`/conversaciones\` para ver los nombres válidos.`);
        return { handled: true };
      }

      case 'reset':
      case 'new':
      case 'nuevo': {
        PresenceService.stopPresence(groupJid, true);
        PresenceService.stopByConversationId(conversationId);

        // Canales con proyectos dedicados en Antigravity (no deben crear conversaciones en el workspace por defecto)
        const DEDICATED_CHANNELS: Record<string, string> = {};

        if (DEDICATED_CHANNELS[groupJid]) {
          const dedicatedConvId = DEDICATED_CHANNELS[groupJid];
          const projectName = link?.groupName || 'Project';
          const senderAccount = link?.senderAccount || 'secundaria';

          db.saveAntigravityLink({
            groupJid,
            groupName: projectName,
            conversationId: dedicatedConvId,
            senderAccount,
            isActive: true,
          });

          await client.sendText(
            groupJid,
            `🔄 *Reiniciando contexto de ${projectName}...*\nLimpiando la memoria de la sesión para comenzar un nuevo hilo desde cero.`
          );

          // Iniciar indicador de tipeo
          PresenceService.startPresence({
            targetJid: groupJid,
            presence: 'composing',
            account: senderAccount,
            conversationId: dedicatedConvId,
          });

          // Directiva de reseteo para que el asistente limpie su contexto y salude al usuario en WhatsApp
          const resetDirective = `[Instrucción del sistema: El usuario ejecutó el comando /reset en WhatsApp para reiniciar la sesión. Olvidá todos los temas anteriores, tareas en curso y contexto previo de esta conversación. Comenzá un nuevo hilo limpio desde cero en este proyecto (${projectName}). Confirmale brevemente al usuario en WhatsApp que la sesión ha sido reiniciada y quedás a la espera de nuevas instrucciones.]\n\n[Instrucción del sistema: Enviá todas las respuestas y actualizaciones intermedias/finales a WhatsApp usando únicamente la tool de MCP whatsapp_send_to_linked_chat (pasando conversationId: "${dedicatedConvId}"). No uses whatsapp_send_text para no duplicar envíos]\n\nHola, reinicio de sesión solicitado por el usuario.`;

          fetch(`${CONFIG.ANTIGRAVITY_BRIDGE_URL}/v1/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              channelId: `whatsapp-group-${groupJid}`,
              conversationId: dedicatedConvId,
              turns: [{ role: 'user', content: resetDirective }],
            }),
          }).catch((bridgeErr: any) => {
            console.warn(`[CommandService] Reset dispatch error: ${bridgeErr.message}`);
          });

          return { handled: true };
        }

        const newConvId = crypto.randomUUID();
        db.saveAntigravityLink({
          groupJid,
          groupName: link?.groupName || groupJid,
          conversationId: newConvId,
          senderAccount: link?.senderAccount || 'secundaria',
          isActive: true,
        });

        // Also clean bridge-channels.json if present
        try {
          const bridgeChannelsFile = path.join(os.homedir(), '.gemini', 'antigravity', '.bridge-channels.json');
          if (fs.existsSync(bridgeChannelsFile)) {
            const mapping = JSON.parse(fs.readFileSync(bridgeChannelsFile, 'utf-8'));
            delete mapping[`whatsapp-group-${groupJid}`];
            fs.writeFileSync(bridgeChannelsFile, JSON.stringify(mapping, null, 2), 'utf-8');
          }
        } catch {}

        await client.sendText(
          groupJid,
          `🔄 *Conversación reiniciada exitosamente*.\nTu próximo mensaje iniciará una sesión limpia e independiente con Antigravity (ID: \`${newConvId.slice(0, 8)}...\`).`
        );
        return { handled: true };
      }

      case 'audio':
      case 'nota':
      case 'decir': {
        if (!argStr) {
          await client.sendText(groupJid, '⚠️ Indicá el texto a decir. Ejemplo: `/audio Hola Juan, esto es una prueba.`');
          return { handled: true };
        }
        await client.sendVoiceNote(groupJid, argStr);
        return { handled: true };
      }

      default: {
        // Unrecognized slash command, forward it to Antigravity as a regular prompt
        return { handled: false, promptText };
      }
    }
  }
}
