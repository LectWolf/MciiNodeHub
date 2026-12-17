import { startLocalStack } from './local-stack.js';
import { startServer } from '../src/server.js';

const stack=await startLocalStack({persistent:true,pgPort:55432,redisPort:56379});
let server;
try {
  server=await startServer({databaseUrl:stack.databaseUrl,redisUrl:stack.redisUrl,testCountry:'CN',serveWeb:true});
} catch (error) {
  await stack.close();
  throw error;
}
console.log('MCII local desktop API',server.url);
for (const sig of ['SIGINT','SIGTERM']) process.once(sig,async()=>{
  await server.close(); await stack.close(); process.exit(0);
});
