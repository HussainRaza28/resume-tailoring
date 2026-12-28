/** Native dialogs, the clipboard and pictures. */

import type { Picture } from "./api";
import { call } from "./ipc";

export const pickFolder = (defaultPath = "") => call<string | null>("pick_folder", { defaultPath });
export const pickTexFile = () => call<string | null>("pick_tex_file");
/** Pick a program file, such as the claude or codex command. */
export const pickProgram = () => call<string | null>("pick_program");
/** Show a file in Finder or Explorer. */
export const reveal = (path: string) => call<void>("reveal", { path });

export async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Some webviews only allow the clipboard API on https pages; fall back to a hidden textarea.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

/** A file's bytes as base64. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject({ kind: "io", message: "That file could not be read." });
    reader.readAsDataURL(file);
  });
}

/** Longer sides than this say nothing more to a model, and phone screenshots go well past it. */
const MAX_SIDE = 1800;

/** A picture ready to send. A large one is scaled down first. */
export async function readPicture(file: File): Promise<Picture> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw { kind: "invalid", message: "That picture could not be read. Use a PNG or JPEG." };
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 1_500_000 && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    return { media_type: file.type, data: await fileToBase64(file) };
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { media_type: "image/jpeg", data: canvas.toDataURL("image/jpeg", 0.88).split(",", 2)[1] };
}

/** The pictures in a paste or a drop. */
export function picturesIn(data: DataTransfer | null): File[] {
  return Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? "⌘" : "Ctrl+";
export const isMod = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);
