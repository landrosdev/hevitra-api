/* fonction Vercel : délègue à l'instance Nest partagée de src/main.ts, créée une seule fois par instance */
import { handleRequest } from '../src/main.js';

export default handleRequest;
