import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import contractJson from './contract.json' with { type: 'json' };

export const createClient = (url) => postgres({ contract: contractFromJson(contractJson), url, poolOptions: { max: 10 } });
