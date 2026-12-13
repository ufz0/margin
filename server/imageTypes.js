/**
 * Image magic-byte detection shared by document images and profile pictures.
 * The declared Content-Type is never trusted; the file head decides the type.
 */
export const IMAGE_TYPES = {
  png: { extension: "png", contentType: "image/png" },
  jpg: { extension: "jpg", contentType: "image/jpeg" },
  gif: { extension: "gif", contentType: "image/gif" },
  webp: { extension: "webp", contentType: "image/webp" },
};

export function detectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;

  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return IMAGE_TYPES.png;
  }

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return IMAGE_TYPES.jpg;
  }

  const head = buffer.subarray(0, 12).toString("ascii");
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return IMAGE_TYPES.gif;
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return IMAGE_TYPES.webp;

  return null;
}