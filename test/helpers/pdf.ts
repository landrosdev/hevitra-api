import PDFDocument from 'pdfkit';

/* phrases originales, assemblées pour simuler une vraie page de texte */
const SENTENCES = [
  "La photosynthèse transforme l'énergie lumineuse en énergie chimique dans les chloroplastes des feuilles.",
  'Le dioxyde de carbone entre par les stomates tandis que les racines puisent l’eau dans le sol.',
  'La chlorophylle absorbe surtout la lumière bleue et rouge, ce qui donne aux feuilles leur couleur verte.',
  'Le cycle de Calvin fixe le carbone dans le stroma grâce à l’ATP et au NADPH produits pendant la phase lumineuse.',
  'Un rapport annuel présente le chiffre d’affaires, les charges d’exploitation et le résultat net de l’exercice.',
  'La trésorerie mesure les liquidités disponibles et permet de juger la capacité de l’entreprise à payer ses dettes.',
  'Les normes comptables imposent de comparer chaque poste avec celui de l’année précédente.',
  'Une bonne documentation technique décrit l’installation, la configuration et les erreurs les plus fréquentes.',
];

/* environ `words` mots de texte réaliste, préfixés par un marqueur de page reconnaissable */
export function frenchPage(page: number, words = 350): string {
  const out: string[] = [`Marqueur page ${page}.`];
  let count = 3;
  for (let i = page; count < words; i++) {
    const s = SENTENCES[i % SENTENCES.length];
    out.push(s);
    count += s.split(' ').length;
  }
  return out.join(' ');
}

function render(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, autoFirstPage: false });
    const parts: Buffer[] = [];
    doc.on('data', (b: Buffer) => parts.push(b));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    draw(doc);
    doc.end();
  });
}

/* un PDF de texte : une entrée du tableau = une page */
export function makePdf(pages: string[]): Promise<Buffer> {
  return render((doc) => {
    for (const text of pages) {
      doc.addPage();
      doc.fontSize(9).text(text, { lineGap: 1 });
    }
  });
}

/* comme un PDF scanné : des pages dessinées, sans aucune couche de texte */
export function makeImageOnlyPdf(pageCount: number): Promise<Buffer> {
  return render((doc) => {
    for (let p = 0; p < pageCount; p++) {
      doc.addPage();
      for (let y = 60; y < 760; y += 14) doc.rect(50, y, 400 + ((y * 7) % 90), 8).fill('#333');
    }
  });
}
