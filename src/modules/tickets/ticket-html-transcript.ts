import { AttachmentBuilder, type Message, type TextChannel } from 'discord.js';
import { STORE_BRAND, formatWib } from '../../utils/format.js';

export interface TranscriptMessageAttachment {
  name: string;
  url: string;
  contentType: string | null;
  sizeBytes: number;
}

export interface TranscriptMessageEmbed {
  title: string | null;
  description: string | null;
  fields: Array<{ name: string; value: string }>;
}

export interface TranscriptMessageEntry {
  id: string;
  authorId: string;
  authorTag: string;
  isBot: boolean;
  avatarUrl: string | null;
  content: string;
  createdAtIso: string;
  embeds: TranscriptMessageEmbed[];
  attachments: TranscriptMessageAttachment[];
}

export interface BuildTicketHtmlTranscriptInput {
  title: string;
  channelName: string;
  channelId: string;
  summaryLines: readonly string[];
  deletedByLabel: string;
  archivedAtIso?: string;
  messages: readonly TranscriptMessageEntry[];
}

const MAX_TRANSCRIPT_MESSAGES = 500;
const FETCH_BATCH_SIZE = 100;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function redactSensitiveCodeBlocks(raw: string): string {
  // Never expose fenced code blocks (which may hold redeemed digital stock codes) in transcripts.
  return raw.replace(/```[\s\S]*?```/g, '[Blok kode disensor demi keamanan]');
}

function stripDiscordCustomEmojiMarkup(raw: string): string {
  return raw.replace(/<a?:([a-zA-Z0-9_]+):\d+>/g, ':$1:');
}

function formatMessageTextToHtml(raw: string): string {
  const redacted = stripDiscordCustomEmojiMarkup(redactSensitiveCodeBlocks(raw.trim()));
  if (!redacted) {
    return '';
  }

  // Escape first, then safely linkify http/https URLs and preserve line breaks.
  const escaped = escapeHtml(redacted);
  const linked = escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`,
  );
  return linked.replace(/\r?\n/g, '<br />');
}

function cleanSummaryLine(line: string): string {
  return stripDiscordCustomEmojiMarkup(line)
    .replace(/^[•*-]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/<@!?(\d+)>/g, 'User #$1')
    .replace(/<#(\d+)>/g, 'Channel #$1')
    .replace(/<@&(\d+)>/g, 'Role #$1')
    .replace(/—/g, ', ')
    .trim();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildTranscriptFilename(title: string, archivedAt = new Date()): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'tiket';
  const wib = new Date(archivedAt.getTime() + 7 * 60 * 60 * 1000);
  const y = wib.getUTCFullYear();
  const mo = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const d = String(wib.getUTCDate()).padStart(2, '0');
  const h = String(wib.getUTCHours()).padStart(2, '0');
  const mi = String(wib.getUTCMinutes()).padStart(2, '0');
  return `arsip-${slug}-${y}${mo}${d}-${h}${mi}.html`;
}

export async function fetchAllTicketMessages(
  channel: TextChannel,
  maxMessages = MAX_TRANSCRIPT_MESSAGES,
): Promise<TranscriptMessageEntry[]> {
  const collected: Message[] = [];
  let beforeId: string | undefined;

  while (collected.length < maxMessages) {
    const remaining = maxMessages - collected.length;
    const batchLimit = Math.min(FETCH_BATCH_SIZE, remaining);
    const fetched = await channel.messages.fetch(
      beforeId ? { limit: batchLimit, before: beforeId } : { limit: batchLimit },
    );

    if (fetched.size === 0) {
      break;
    }

    const batchValues = [...fetched.values()];
    collected.push(...batchValues);
    beforeId = batchValues[batchValues.length - 1]?.id;

    if (fetched.size < batchLimit) {
      break;
    }
  }

  return collected.reverse().map((msg) => ({
    id: msg.id,
    authorId: msg.author.id,
    authorTag: msg.member?.displayName ?? msg.author.globalName ?? msg.author.username,
    isBot: msg.author.bot,
    avatarUrl: msg.author.displayAvatarURL({ size: 64 }),
    content: msg.content,
    createdAtIso: msg.createdAt.toISOString(),
    embeds: msg.embeds.map((e) => ({
      title: e.title ?? null,
      description: e.description ?? null,
      fields: e.fields.map((f) => ({ name: f.name, value: f.value })),
    })),
    attachments: [...msg.attachments.values()].map((a) => ({
      name: a.name,
      url: a.url,
      contentType: a.contentType,
      sizeBytes: a.size,
    })),
  }));
}

export function renderTicketTranscriptHtml(input: BuildTicketHtmlTranscriptInput): string {
  const archivedAtIso = input.archivedAtIso ?? new Date().toISOString();
  const safeTitle = escapeHtml(input.title.replace(/—/g, ', '));
  const safeChannelName = escapeHtml(input.channelName);
  const safeDeletedBy = escapeHtml(input.deletedByLabel);

  const summaryHtml = input.summaryLines
    .map((line) => cleanSummaryLine(line))
    .filter((line) => line.length > 0)
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join('\n');

  const messagesHtml =
    input.messages.length === 0
      ? '<p class="empty-msg">Tidak ada pesan yang terekam pada channel tiket ini.</p>'
      : input.messages
          .map((msg) => {
            const initial = escapeHtml((msg.authorTag.trim()[0] ?? '?').toUpperCase());
            const avatarMarkup = msg.avatarUrl
              ? `<img src="${escapeHtml(msg.avatarUrl)}" alt="" width="36" height="36" class="avatar" onerror="this.style.display='none'" />`
              : `<span class="avatar-fallback" aria-hidden="true">${initial}</span>`;

            const badge = msg.isBot ? '<span class="role-badge">BOT</span>' : '';
            const bodyHtml = formatMessageTextToHtml(msg.content);

            const embedsHtml = msg.embeds
              .map((embed) => {
                const titleBlock = embed.title
                  ? `<p class="embed-title">${escapeHtml(stripDiscordCustomEmojiMarkup(embed.title).replace(/—/g, ', '))}</p>`
                  : '';
                const descBlock = embed.description
                  ? `<div class="embed-desc">${formatMessageTextToHtml(embed.description)}</div>`
                  : '';
                const fieldsBlock =
                  embed.fields.length > 0
                    ? `<dl class="embed-fields">${embed.fields
                        .map(
                          (f) =>
                            `<div class="embed-field"><dt>${escapeHtml(stripDiscordCustomEmojiMarkup(f.name))}</dt><dd>${formatMessageTextToHtml(f.value)}</dd></div>`,
                        )
                        .join('')}</dl>`
                    : '';
                if (!titleBlock && !descBlock && !fieldsBlock) {
                  return '';
                }
                return `<div class="embed-box">${titleBlock}${descBlock}${fieldsBlock}</div>`;
              })
              .join('');

            const attachmentsHtml =
              msg.attachments.length > 0
                ? `<div class="attachments">${msg.attachments
                    .map((att) => {
                      const isImage =
                        Boolean(att.contentType?.startsWith('image/')) ||
                        /\.(png|jpe?g|gif|webp)$/i.test(att.name);
                      const safeUrl = escapeHtml(att.url);
                      const safeName = escapeHtml(att.name);
                      if (isImage) {
                        return `<figure class="att-figure"><a href="${safeUrl}" target="_blank" rel="noopener noreferrer"><img src="${safeUrl}" alt="${safeName}" class="att-img" loading="lazy" /></a><figcaption>${safeName} (${formatBytes(att.sizeBytes)})</figcaption></figure>`;
                      }
                      return `<p class="att-file"><a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeName}</a> (${formatBytes(att.sizeBytes)})</p>`;
                    })
                    .join('')}</div>`
                : '';

            return `
              <article class="msg-row">
                <div class="msg-avatar">${avatarMarkup}</div>
                <div class="msg-main">
                  <div class="msg-meta">
                    <span class="msg-author">${escapeHtml(msg.authorTag)}</span>
                    ${badge}
                    <span class="msg-id">ID ${escapeHtml(msg.authorId)}</span>
                    <time class="msg-time" datetime="${escapeHtml(msg.createdAtIso)}">${escapeHtml(formatWib(msg.createdAtIso))}</time>
                  </div>
                  ${bodyHtml ? `<div class="msg-body">${bodyHtml}</div>` : ''}
                  ${embedsHtml}
                  ${attachmentsHtml}
                </div>
              </article>
            `;
          })
          .join('\n');

  return `<!doctype html>
<html lang="id" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Arsip Tiket ${safeTitle} | ${escapeHtml(STORE_BRAND.name)}</title>
    <style>
      :root, [data-theme="light"] {
        --bg-canvas: #f6f2ea;
        --bg-surface: #ffffff;
        --bg-subtle: #efe9dd;
        --border-subtle: #d4c9b8;
        --border-strong: #7a6b58;
        --text-primary: #1b100a;
        --text-secondary: #54463a;
        --accent: #8c5c14;
        --accent-ink: #ffffff;
      }
      [data-theme="dark"] {
        --bg-canvas: #160f0b;
        --bg-surface: #211711;
        --bg-subtle: #2c1f17;
        --border-subtle: #3f2e23;
        --border-strong: #8a715d;
        --text-primary: #f5efe6;
        --text-secondary: #c6b7a6;
        --accent: #d49e3f;
        --accent-ink: #160f0b;
      }
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--bg-canvas);
        color: var(--text-primary);
        font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
        line-height: 1.55;
      }
      a { color: var(--accent); text-underline-offset: 2px; word-break: break-all; }
      button { cursor: pointer; font-family: inherit; }
      :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
      .page {
        max-width: 960px;
        margin: 0 auto;
        padding: 1.25rem 1rem 2.5rem;
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
      }
      .header-card {
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-top: 3px solid var(--accent);
        border-radius: 4px;
        padding: 1.25rem;
        display: flex;
        flex-direction: column;
        gap: 0.9rem;
      }
      .header-top {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .kicker {
        margin: 0;
        font-size: 0.78rem;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--text-secondary);
      }
      h1 {
        margin: 0.15rem 0 0;
        font-family: "Iowan Old Style", "Palatino Linotype", Georgia, serif;
        font-size: clamp(1.3rem, 3vw, 1.8rem);
        line-height: 1.2;
      }
      .meta-strip {
        margin: 0.25rem 0 0;
        font-size: 0.86rem;
        color: var(--text-secondary);
      }
      .theme-btn {
        min-height: 44px;
        padding: 0.5rem 0.9rem;
        border-radius: 4px;
        border: 1px solid var(--border-strong);
        background: var(--bg-surface);
        color: var(--text-primary);
        font-size: 0.86rem;
        font-weight: 600;
      }
      .theme-btn:hover { background: var(--bg-subtle); }
      .summary-list {
        margin: 0;
        padding: 0.85rem 1rem 0.85rem 1.75rem;
        background: var(--bg-subtle);
        border-radius: 4px;
        font-size: 0.9rem;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .transcript-panel {
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-radius: 4px;
        padding: 1rem 1.15rem;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .panel-heading {
        margin: 0 0 0.75rem;
        padding-bottom: 0.65rem;
        border-bottom: 1px solid var(--border-subtle);
        font-family: "Iowan Old Style", "Palatino Linotype", Georgia, serif;
        font-size: 1.1rem;
      }
      .msg-row {
        display: grid;
        grid-template-columns: 36px minmax(0, 1fr);
        gap: 0.75rem;
        padding: 0.8rem 0;
        border-bottom: 1px solid var(--border-subtle);
      }
      .msg-row:last-child { border-bottom: 0; }
      .avatar {
        width: 36px;
        height: 36px;
        border-radius: 50%;
        object-fit: cover;
        display: block;
      }
      .avatar-fallback {
        width: 36px;
        height: 36px;
        border-radius: 50%;
        background: var(--bg-subtle);
        border: 1px solid var(--border-subtle);
        display: grid;
        place-items: center;
        font-weight: 700;
        font-size: 0.9rem;
      }
      .msg-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 0.45rem;
        margin-bottom: 0.25rem;
      }
      .msg-author { font-weight: 700; font-size: 0.94rem; }
      .role-badge {
        background: var(--accent);
        color: var(--accent-ink);
        font-size: 0.7rem;
        font-weight: 700;
        padding: 0.08rem 0.4rem;
        border-radius: 3px;
      }
      .msg-id, .msg-time {
        font-size: 0.78rem;
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
      }
      .msg-body { font-size: 0.93rem; word-break: break-word; }
      .embed-box {
        margin-top: 0.5rem;
        padding: 0.7rem 0.85rem;
        background: var(--bg-subtle);
        border-left: 3px solid var(--accent);
        border-radius: 3px;
        font-size: 0.88rem;
      }
      .embed-title { margin: 0 0 0.3rem; font-weight: 700; }
      .embed-desc { word-break: break-word; }
      .embed-fields {
        margin: 0.5rem 0 0;
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
      }
      .embed-field dt { font-weight: 700; font-size: 0.82rem; }
      .embed-field dd { margin: 0.1rem 0 0; }
      .attachments {
        margin-top: 0.55rem;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }
      .att-figure { margin: 0; }
      .att-img {
        max-width: min(440px, 100%);
        max-height: 360px;
        border-radius: 4px;
        border: 1px solid var(--border-subtle);
        display: block;
      }
      .att-figure figcaption, .att-file {
        margin: 0.25rem 0 0;
        font-size: 0.8rem;
        color: var(--text-secondary);
      }
      .empty-msg { color: var(--text-secondary); font-size: 0.92rem; }
      footer {
        font-size: 0.8rem;
        color: var(--text-secondary);
        text-align: center;
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; }
      }
    </style>
  </head>
  <body>
    <div class="page">
      <header class="header-card">
        <div class="header-top">
          <div>
            <p class="kicker">${escapeHtml(STORE_BRAND.name)} | Arsip Transkrip Tiket</p>
            <h1>${safeTitle}</h1>
            <p class="meta-strip">Channel #${safeChannelName} (${escapeHtml(input.channelId)}) | Diarsipkan ${escapeHtml(formatWib(archivedAtIso))} | Oleh ${safeDeletedBy}</p>
          </div>
          <button id="theme-btn" type="button" class="theme-btn">Mode Gelap</button>
        </div>
        ${summaryHtml ? `<ul class="summary-list">${summaryHtml}</ul>` : ''}
      </header>
      <main class="transcript-panel">
        <h2 class="panel-heading">Riwayat Pesan (${input.messages.length} pesan)</h2>
        ${messagesHtml}
      </main>
      <footer>
        <p>Dokumen arsip resmi ${escapeHtml(STORE_BRAND.name)}. Blok kode sensitif disensor otomatis demi keamanan.</p>
      </footer>
    </div>
    <script>
      (function () {
        var btn = document.getElementById('theme-btn');
        if (!btn) return;
        btn.addEventListener('click', function () {
          var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
          document.documentElement.setAttribute('data-theme', next);
          btn.textContent = next === 'dark' ? 'Mode Terang' : 'Mode Gelap';
        });
      })();
    </script>
  </body>
</html>`;
}

export function buildTicketTranscriptAttachment(input: BuildTicketHtmlTranscriptInput): {
  attachment: AttachmentBuilder;
  filename: string;
  html: string;
} {
  const archivedAt = input.archivedAtIso ? new Date(input.archivedAtIso) : new Date();
  const filename = buildTranscriptFilename(input.title, archivedAt);
  const html = renderTicketTranscriptHtml(input);
  const attachment = new AttachmentBuilder(Buffer.from(html, 'utf8'), { name: filename });
  return { attachment, filename, html };
}
