import { downloadBlob } from '../../../lib/download-blob.js';

export const saveShipmentLabel = ({ filename, contentType, bytes }: { filename: string; contentType: string; bytes: Uint8Array }): void => {
  downloadBlob(new Blob([Uint8Array.from(bytes)], { type: contentType }), filename);
};
