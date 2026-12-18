/**
 * Utilitários de preparação rápida de mídia no navegador para leitura de Folha com IA:
 * - Redimensiona/comprime imagens grandes para JPEG leve (~120–200 KB)
 * - Renderiza apenas a página 1 de PDFs escaneados/com recibos em JPEG leve,
 *   evitando enviar PDFs multi-página de vários MB para o servidor.
 */

export async function compressImageFileToJpegBase64(
  file: File,
  maxWidth = 1600,
  quality = 0.85
): Promise<{ base64: string; mimeType: 'image/jpeg' }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível abrir a imagem selecionada.'));
      el.src = objectUrl;
    });

    const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas indisponível no navegador.');

    // Fundo branco evita transparência de PNG virar fundo preto no JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const idx = dataUrl.indexOf(',');
    return {
      base64: idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl,
      mimeType: 'image/jpeg',
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function renderPdfPageToJpegBase64(
  page: any,
  maxWidth = 1600,
  quality = 0.85
): Promise<{ base64: string; mimeType: 'image/jpeg' }> {
  const baseViewport = page.getViewport({ scale: 1 });
  const targetScale = Math.min(2.2, Math.max(1.2, maxWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale: targetScale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível para renderizar o PDF.');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const idx = dataUrl.indexOf(',');
  return {
    base64: idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl,
    mimeType: 'image/jpeg',
  };
}
