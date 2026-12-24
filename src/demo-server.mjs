import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
const page=readFileSync(new URL('../demo/index.html', import.meta.url));
createServer((req,res)=>{if(req.url!=='/'){res.writeHead(404);return res.end();}res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(page);}).listen(8792,'127.0.0.1',()=>console.log('Open http://127.0.0.1:8792'));
