import { readFileSync } from 'node:fs';
import { envSchema } from './env.schema.js';

/* .env.example liste toutes les variables du schéma (obligatoires et facultatives) et rien d'autre : les deux listes doivent être identiques */
describe('.env.example', () => {
  const example = readFileSync(
    new URL('../../.env.example', import.meta.url),
    'utf8',
  );

  const exampleKeys = example
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line))
    .map((line) => line.slice(0, line.indexOf('=')));

  const schemaKeys = Object.keys(envSchema.shape);

  it('ne contient que des variables présentes dans le schéma d’environnement', () => {
    expect(exampleKeys.length).toBeGreaterThan(0);
    for (const key of exampleKeys) {
      expect(
        schemaKeys,
        `${key} est dans .env.example mais absent de env.schema.ts`,
      ).toContain(key);
    }
  });

  it('contient toutes les variables du schéma, sans doublon', () => {
    expect(new Set(exampleKeys).size).toBe(exampleKeys.length);
    for (const key of schemaKeys) {
      expect(
        exampleKeys,
        `${key} est dans env.schema.ts mais absent de .env.example`,
      ).toContain(key);
    }
    expect(exampleKeys).toHaveLength(schemaKeys.length);
  });
});
