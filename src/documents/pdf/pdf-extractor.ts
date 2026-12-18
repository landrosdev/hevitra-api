import { Injectable } from '@nestjs/common';
import { Worker } from 'node:worker_threads';
import { PdfTooManyPagesError, PdfUnreadableError } from '../../http/errors.js';

export interface ExtractedPdf {
  pageCount: number;
  pages: string[];
}

/* délai maximal d'extraction : au-delà, le thread est tué */
export const EXTRACTION_TIMEOUT_MS = 20_000;

/* .ts depuis les sources (tests), .js depuis dist (app compilée) */
const WORKER_URL = new URL(
  `./pdf-extract.worker.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`,
  import.meta.url,
);

type WorkerMessage =
  | { type: 'ok'; pageCount: number; pages: string[] }
  | { type: 'too-many-pages'; pageCount: number };

@Injectable()
export class PdfExtractor {
  /* texte brut page par page ; le fichier reste en mémoire et n'est jamais écrit sur disque */
  extract(buffer: Buffer, maxPages: number): Promise<ExtractedPdf> {
    /* copie dans un ArrayBuffer à soi pour le transférer au thread sans le dupliquer */
    const data = new Uint8Array(buffer);
    const worker = new Worker(WORKER_URL, {
      workerData: { data, maxPages },
      transferList: [data.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });

    return new Promise<ExtractedPdf>((resolve, reject) => {
      const timer = setTimeout(() => {
        void worker.terminate();
        reject(new PdfUnreadableError("Extraction du PDF trop longue : le fichier est peut-être corrompu"));
      }, EXTRACTION_TIMEOUT_MS);

      const done = (fn: () => void) => {
        clearTimeout(timer);
        void worker.terminate();
        fn();
      };

      worker.once('message', (msg: WorkerMessage) =>
        done(() =>
          msg.type === 'too-many-pages'
            ? reject(
                new PdfTooManyPagesError(
                  `Le PDF a ${msg.pageCount} pages : le maximum est de ${maxPages} pages`,
                ),
              )
            : resolve({ pageCount: msg.pageCount, pages: msg.pages }),
        ),
      );
      /* jamais de détail du contenu dans l'erreur renvoyée */
      worker.once('error', () =>
        done(() => reject(new PdfUnreadableError('PDF illisible ou corrompu'))),
      );
      worker.once('exit', (code) => {
        if (code !== 0) done(() => reject(new PdfUnreadableError('PDF illisible ou corrompu')));
      });
    });
  }
}
