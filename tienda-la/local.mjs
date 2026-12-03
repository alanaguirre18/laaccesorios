import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import handler from './api/store.js';

const root = resolve('public');
const types = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg'};
const port = Number(process.env.PORT || 3000);
process.env.APP_URL ||= 'http://localhost:' + port;
createServer(async (req,res) => {
  const url = new URL(req.url,'http://localhost');
  if (['/api/store','/api/webhook'].includes(url.pathname)) {
    res.status = status => { res.statusCode=status; return res; };
    res.json = data => { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(data)); };
    return handler(req,res,url.pathname === '/api/webhook');
  }
  const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(root+'/') || !types[extname(path)]) return res.writeHead(404).end();
  try {
    const bytes = await readFile(path);
    res.writeHead(200,{'Content-Type':types[extname(path)]}).end(bytes);
  }
  catch { res.statusCode=404; res.end(); }
}).listen(port,()=>console.log('Tienda disponible en http://localhost:'+port));
