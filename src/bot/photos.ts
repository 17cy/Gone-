import fs from "node:fs";
import path from "node:path";
import type { Api, Context } from "grammy";
import { config } from "../config.js";

const DEBOUNCE_MS = 3000;
const MAX_PHOTOS = 12;

interface Batch {
  fileIds: string[];
  note?: string;
  timer: NodeJS.Timeout;
}

/**
 * Collects photos per chat. A media group (album) or several single photos sent within
 * 3 seconds become one batch. `onBatch` fires once per batch.
 */
export class PhotoBatcher {
  private batches = new Map<number, Batch>();

  constructor(private onBatch: (chatId: number, userId: number, fileIds: string[], note?: string) => void) {}

  add(ctx: Context) {
    const msg = ctx.message;
    if (!msg || !ctx.from) return;
    let fileId: string | undefined;
    if (msg.photo?.length) fileId = msg.photo[msg.photo.length - 1].file_id; // largest size
    else if (msg.document?.mime_type?.startsWith("image/")) {
      if ((msg.document.file_size ?? 0) > 4.5 * 1024 * 1024) {
        void ctx.reply("That image file is too large. Please send it as a photo (not as a file).");
        return;
      }
      fileId = msg.document.file_id;
    }
    if (!fileId) return;

    const chatId = msg.chat.id;
    const userId = ctx.from.id;
    const existing = this.batches.get(chatId);
    if (existing) clearTimeout(existing.timer);
    const fileIds = existing?.fileIds ?? [];
    if (fileIds.length < MAX_PHOTOS) fileIds.push(fileId);
    const note = msg.caption ?? existing?.note;
    const timer = setTimeout(() => {
      this.batches.delete(chatId);
      this.onBatch(chatId, userId, fileIds, note);
    }, DEBOUNCE_MS);
    this.batches.set(chatId, { fileIds, note, timer });
  }
}

/**
 * Downloads a Telegram file to disk. The download URL contains the bot token,
 * so it is built here, used once, and never logged or stored.
 */
export async function downloadTelegramFile(api: Api, fileId: string, dest: string): Promise<Buffer> {
  const file = await api.getFile(fileId);
  if (!file.file_path) throw new Error("Telegram returned no file path");
  const res = await fetch(`https://api.telegram.org/file/bot${config.TELEGRAM_BOT_TOKEN}/${file.file_path}`);
  if (!res.ok) throw new Error(`Photo download failed (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return buf;
}
