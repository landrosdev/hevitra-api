import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module.js';
import { DocumentsService } from '../../documents/documents.service.js';

/* npm run seed:examples : à lancer à la main, relançable sans doublon (un titre déjà présent est ignoré) */
const EXAMPLES = [
  { file: 'guide-photosynthese.pdf', title: 'Guide de la photosynthèse' },
  { file: 'reglement-mediatheque.pdf', title: 'Règlement de la médiathèque des Tilleuls (fictif)' },
];

/* PDF lus depuis les sources : contenu original écrit pour le projet, publiable */
const EXAMPLES_DIR = join(process.cwd(), 'src', 'databases', 'seeds', 'examples');

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
try {
  const documents = app.get(DocumentsService);
  for (const { file, title } of EXAMPLES) {
    if (await documents.findExampleByTitle(title)) {
      console.log(`= déjà présent : ${title}`);
      continue;
    }
    /* même chemin qu'un envoi : validations, extraction, découpage, embeddings, transaction */
    const doc = await documents.upload(await readFile(join(EXAMPLES_DIR, file)), title, { example: true });
    console.log(`+ ajouté : ${title} (${doc.pageCount} pages, ${doc.chunkCount} morceaux)`);
  }
} finally {
  await app.close();
}
