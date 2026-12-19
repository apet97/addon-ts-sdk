import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 8080);

createServer((request, response) => {
  response.writeHead(404);
  response.end();
}).listen(port, "127.0.0.1");
