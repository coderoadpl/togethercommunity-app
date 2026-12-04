export const saveShipmentLabel = (file: { filename: string; contentType: string; bytes: Uint8Array }) => {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(file.bytes)], { type: file.contentType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.filename;
  anchor.click();
  URL.revokeObjectURL(url);
};
