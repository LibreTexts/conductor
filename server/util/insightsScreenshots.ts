import { z } from "zod";
import sharp from "sharp";

const maxBytes = 2_000_000;
export const insightsScreenshotsSchema = z.array(z.object({
  name: z.string().min(1).max(255),
  dataUrl: z.string().max(Math.ceil(maxBytes / 3) * 4 + 40)
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
}).strict()).max(3);
export type InsightsScreenshot = z.infer<typeof insightsScreenshotsSchema>[number];
export const insightsMessageSchema = z.object({
  message: z.string().trim().max(6000), sessionId: z.string().uuid().optional(),
  screenshots: insightsScreenshotsSchema.optional(),
}).strict().refine(value => !!value.message || !!value.screenshots?.length, "Add a message or screenshot.");

export async function normalizeInsightsScreenshots(input: unknown): Promise<InsightsScreenshot[]> {
  const images = insightsScreenshotsSchema.parse(input ?? []);
  return Promise.all(images.map(async image => {
    const buffer = Buffer.from(image.dataUrl.split(",")[1], "base64");
    if (buffer.length > maxBytes) throw new Error("Each screenshot must be under 2 MB.");
    // Decode before model invocation: reject invalid images, SVGs and excessive
    // pixel dimensions, remove metadata, and bound the visual input resolution.
    const decoder = sharp(buffer, { limitInputPixels: 40_000_000 });
    const metadata = await decoder.metadata();
    if (!["png", "jpeg", "webp"].includes(metadata.format || "") || (metadata.pages || 1) > 1) throw new Error("Use a PNG, JPEG or WebP screenshot.");
    const normalized = await decoder.rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
    return { name: image.name, dataUrl: `data:image/jpeg;base64,${normalized.toString("base64")}` };
  }));
}
export function insightsMessageContent(message: string, screenshots: InsightsScreenshot[]) {
  return screenshots.length ? [
    { type: "text" as const, text: message || "Please inspect the attached screenshots and help me understand what is shown." },
    ...screenshots.map(image => ({ type: "image_url" as const, image_url: { url: image.dataUrl, detail: "auto" as const } })),
  ] : message;
}
