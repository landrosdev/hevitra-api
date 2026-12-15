import { parentPort, workerData } from 'node:worker_threads';
import { extractText, getDocumentProxy } from 'unpdf';

/* tourne dans un thread séparé : le service peut le tuer si un PDF piégé bloque l'extraction */
const { data, maxPages } = workerData as { data: Uint8Array; maxPages: number };

const pdf = await getDocumentProxy(data);
try {
  /* nombre de pages vérifié avant d'extraire le texte : un PDF trop long n'est pas lu */
  if (pdf.numPages > maxPages) {
    parentPort!.postMessage({ type: 'too-many-pages', pageCount: pdf.numPages });
  } else {
    const { text } = await extractText(pdf, { mergePages: false });
    parentPort!.postMessage({ type: 'ok', pageCount: pdf.numPages, pages: text });
  }
} finally {
  await pdf.loadingTask.destroy();
}
