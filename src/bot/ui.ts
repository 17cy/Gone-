import fs from "node:fs";
import { InputFile, InputMediaBuilder, type Api, type InlineKeyboard } from "grammy";
import { downloadTelegramFile } from "./photos.js";

export interface Progress {
  update(text: string): Promise<void>;
  done(text: string, kb?: InlineKeyboard): Promise<void>;
}

/** Messages are plain text: strip emojis, including any in Claude-written text. */
export const plain = (t: string) =>
  t.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{20E3}]/gu, "").replace(/[ \t]{2,}/g, " ");

/** Thin wrapper over the Telegram API so workflow code doesn't depend on grammY details. */
export class Ui {
  constructor(public api: Api) {}

  async send(chatId: number, text: string, kb?: InlineKeyboard): Promise<number> {
    text = plain(text);
    const m = await this.api.sendMessage(chatId, text, { reply_markup: kb, link_preview_options: { is_disabled: true } });
    return m.message_id;
  }

  async edit(chatId: number, messageId: number, text: string, kb?: InlineKeyboard) {
    text = plain(text);
    await this.api
      .editMessageText(chatId, messageId, text, { reply_markup: kb, link_preview_options: { is_disabled: true } })
      .catch(async (e) => {
        // "message is not modified" is harmless; anything else: send a fresh message instead
        if (!String(e?.description ?? e).includes("not modified")) await this.send(chatId, text, kb);
      });
  }

  /** A "working on it" message that is later edited into the result. */
  async progress(chatId: number, text: string): Promise<Progress> {
    await this.api.sendChatAction(chatId, "typing").catch(() => {});
    const id = await this.send(chatId, text);
    return {
      update: (t) => this.edit(chatId, id, t),
      done: (t, kb) => this.edit(chatId, id, t, kb),
    };
  }

  async sendPhoto(chatId: number, path: string, caption?: string, kb?: InlineKeyboard) {
    await this.api.sendPhoto(chatId, new InputFile(fs.createReadStream(path)), {
      caption: caption?.slice(0, 1024),
      reply_markup: kb,
    });
  }

  async sendAlbum(chatId: number, paths: string[]) {
    const existing = paths.filter((p) => fs.existsSync(p)).slice(0, 10);
    if (existing.length === 0) return;
    if (existing.length === 1) return this.sendPhoto(chatId, existing[0]);
    await this.api.sendMediaGroup(
      chatId,
      existing.map((p) => InputMediaBuilder.photo(new InputFile(fs.createReadStream(p)))),
    );
  }

  download(fileId: string, dest: string) {
    return downloadTelegramFile(this.api, fileId, dest);
  }
}
