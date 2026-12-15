import { cleanPageText, isPdf, sanitizeTitle } from './pdf-text.js';

describe('isPdf', () => {
  it('lit la signature du contenu, pas le nom', () => {
    expect(isPdf(Buffer.from('%PDF-1.7\n...'))).toBe(true);
    expect(isPdf(Buffer.from('Bonjour, je suis un .txt'))).toBe(false);
    expect(isPdf(Buffer.from(''))).toBe(false);
  });
});

describe('cleanPageText', () => {
  it('recolle les mots coupés et compacte les espaces', () => {
    expect(cleanPageText('  La photo-\nsynthèse   produit\n\n de l’oxygène \t ')).toBe(
      'La photosynthèse produit de l’oxygène',
    );
  });
});

describe('sanitizeTitle', () => {
  it('retire chemin, extension, balises et caractères de contrôle', () => {
    expect(sanitizeTitle('C:\\Users\\x\\<script>rapport_final\u0007.PDF')).toBe('scriptrapport final');
  });

  it('garde les accents décodés en latin1 par multer', () => {
    const latin1 = Buffer.from('Rapport été.pdf', 'utf8').toString('latin1');
    expect(sanitizeTitle(latin1)).toBe('Rapport été');
  });

  it('a un titre par défaut et coupe à 120 caractères', () => {
    expect(sanitizeTitle('.pdf')).toBe('Document sans titre');
    expect(sanitizeTitle(undefined)).toBe('Document sans titre');
    expect(sanitizeTitle('a'.repeat(300) + '.pdf')).toHaveLength(120);
  });
});
