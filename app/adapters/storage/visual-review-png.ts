export const maxVisualReviewPngBytes = 12 * 1024 * 1024;
const maxPixels = 16_000_000;
const maxDimension = 16_384;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

type PngIssue = { issue: 'invalid-png' | 'png-limit' };
type PngBounds = { width: number; height: number };

export const readVisualReviewPngHeader = (bytes: Buffer): PngBounds | PngIssue => {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    return { issue: 'invalid-png' };
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height) return { issue: 'invalid-png' };
  if (width > maxDimension || height > maxDimension || width * height > maxPixels) return { issue: 'png-limit' };
  return { width, height };
};

export const loadVisualReviewPngNormalizer = async () => {
  const { default: sharp } = await import('sharp');
  return async (bytes: Buffer): Promise<(PngBounds & { data: Buffer }) | PngIssue> => {
    const bounds = readVisualReviewPngHeader(bytes);
    if ('issue' in bounds) return bounds;
    try {
      const { data, info } = await sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning' })
        .timeout({ seconds: 2 }).png().toBuffer({ resolveWithObject: true });
      if (info.width !== bounds.width || info.height !== bounds.height) return { issue: 'invalid-png' };
      if (data.length > maxVisualReviewPngBytes) return { issue: 'png-limit' };
      return { ...bounds, data };
    } catch { return { issue: 'invalid-png' }; }
  };
};
