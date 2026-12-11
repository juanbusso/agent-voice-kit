---
name: whatsapp-formatting
description: >-
  Guía y estándares para formatear mensajes, reportes y resúmenes para WhatsApp de manera óptima.
  Usá esta skill cuando debas enviar mensajes a WhatsApp o preparar textos para chats móviles,
  evitando que se rompan con asteriscos dobles, numerales (#) o tablas desalineadas.
---

# Manual y Guía de Estilo: Formato Óptimo para WhatsApp

WhatsApp utiliza una variante reducida y particular de marcado de texto que difiere sustancialmente del Markdown estándar de GitHub (CommonMark). Enviar Markdown sin adaptar resulta en mensajes difíciles de leer, con numerales sueltos (`###`), asteriscos dobles sin interpretar (`**`) y tablas completamente desarmadas.

Esta guía establece las reglas, equivalencias y patrones recomendados para redactar mensajes profesionales en WhatsApp.

---

## 1. Tabla de Equivalencias (Markdown vs WhatsApp)

| Elemento | Markdown Estándar (NO USAR) | Formato Nativo WhatsApp | Resultado Visual |
| :--- | :--- | :--- | :--- |
| **Negrita** | `**texto**` o `__texto__` | `*texto*` | **texto** |
| **Cursiva** | `*texto*` | `_texto_` | _texto_ |
| **Negrita + Cursiva** | `***texto***` | `*_texto_*` | **_texto_** |
| **Tachado** | `~~texto~~` | `~texto~` | ~texto~ |
| **Código en línea** | `` `codigo` `` | `` `codigo` `` | `codigo` |
| **Bloque de código** | ```` ```lenguaje ... ``` ```` | ```` ``` ... ``` ```` *(sin nombre de lenguaje)* | Bloque monoespaciado |
| **Títulos / Headers** | `# Título`, `### Subtítulo` | `📌 *TÍTULO*` o `🔹 *Subtítulo:*` | Título limpio y destacado |
| **Enlaces** | `[Ver panel](https://url)` | `Ver panel: https://url` | Texto claro y enlace clickable |
| **Listas** | `* elemento` o `- elemento` | `• elemento` *(viñeta unicode)* | Lista limpia y sin conflictos |
| **Tablas** | `\| Col 1 \| Col 2 \|` | Formato Tarjeta / Clave-Valor | Tarjetas adaptables al ancho del móvil |
| **Separador** | `---` o `***` | `────────────────────` o salto doble | División visual prolija |
| **Tareas** | `- [x] Hecho`, `- [ ] Pendiente` | `✅ Hecho`, `⬜ Pendiente` | Íconos intuitivos |

---

## 2. Jerarquía Visual y Encabezados

WhatsApp **no soporta encabezados tipo `#` o `###`**. Si los usás, el usuario verá:
`### 1. Estado de Cuentas` (con los numerales literales y feos).

### Cómo estructurar secciones:
Usá emojis temáticos como viñeta de encabezado combinados con negrita:
- 🚀 `*Título Principal del Informe*`
- 📌 `*Estado General:*`
- 🔹 `*Detalle de Operaciones:*`
- ⚠️ `*Atención / Bloqueos:*`
- ✅ `*Conclusiones y Próximos Pasos:*`

---

## 3. Conversión de Tablas a Tarjetas Móviles

Las tablas Markdown (`| A | B |`) son el principal motivo de mensajes ilegibles en WhatsApp, porque las pantallas verticales de celulares fuerzan saltos de línea arbitrarios en cada celda.

### ❌ Cómo NO hacerlo (Markdown roto en móvil):
```text
| ID | Contacto | Estado | Último Mensaje |
| --- | --- | --- | --- |
| 1 | Hogar | Al día | 20:08 hs |
| 2 | Nacho | Pendiente | Falta audio |
```

### ✅ Cómo transformarlo para WhatsApp:

#### Opción A: Clave-Valor en 2 columnas
```text
• *Hogar:* Al día (20:08 hs)
• *Nacho:* Pendiente (Falta audio)
```

#### Opción B: Tarjetas Multi-campo (Estructura con árbol)
```text
🔹 *Hogar*
   └ *Estado:* ✅ Al día
   └ *Último Mensaje:* 20:08 hs

🔹 *Nacho Ramón*
   └ *Estado:* ⚠️ Pendiente
   └ *Detalle:* Falta audio
```

---

## 4. Manejo de Enlaces (URLs)

En WhatsApp, los links solo son interactivos si la URL está expuesta como texto plano (`https://...`).
La sintaxis `[Mi Panel](https://panel.ejemplo.com)` no genera un hipervínculo embebido; muestra literalmente `[Mi Panel](https://panel.ejemplo.com)`.

### ✅ Patrón recomendado:
```text
• Podés ingresar al panel acá: https://panel.ejemplo.com
• Documentación: https://docs.ejemplo.com
```

---

## 5. Plantillas de Mensajes

### Plantilla 1: Informe Ejecutivo
```text
🚀 *Informe de Avance: Migración a Base de Datos*

📌 *Resumen del Estado:*
• *Cuentas activas:* 2 conectadas
• *Registros procesados:* 15.420 / 15.420 (100%)
• *Tiempo total:* 3 min 45 seg

🔹 *Principales Hitos:*
✅ Esquema de tablas creado y migrado
✅ Índices de búsqueda optimizados
⬜ Verificación de integridad pendiente

────────────────────
🔗 *Tablero de control:* https://panel.ejemplo.com
```

### Plantilla 2: Alerta / Aprobación Requerida
```text
🔐 *Aprobación Requerida en Pantalla*

Se detectó una operación que requiere confirmación manual:
• *Acción:* Ejecución de script de limpieza
• *Objetivo:* Remover 12 archivos temporales huérfanos
• *Impacto:* Seguro (solo archivos `.tmp`)

Por favor, aprobá la ejecución en la pantalla de Antigravity.
```
