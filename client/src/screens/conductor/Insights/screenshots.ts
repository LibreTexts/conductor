export interface InsightsScreenshot { name: string; dataUrl: string }
export async function prepareInsightsScreenshot(file: File): Promise<InsightsScreenshot> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Choose PNG, JPEG or WebP screenshots.");
  if (!file.size || file.size > 10_000_000) throw new Error("Choose screenshots smaller than 10 MB each.");
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare that screenshot.");
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    if (dataUrl.length > 2_666_690) throw new Error("That screenshot is too large. Crop it and paste again.");
    return { name: (file.name || "Screenshot").slice(0, 255), dataUrl };
  } finally { bitmap.close(); }
}
