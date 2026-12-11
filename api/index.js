// Vercel Function entry point. vercel.json sends every /api/ request here.
const handle = require('../server');

module.exports = (request, response) => {
  // Restore the original path if the rewrite replaced it with /api/index.
  const url = new URL(request.url, 'http://localhost');
  const route = url.searchParams.get('route');
  if (route !== null) {
    url.searchParams.delete('route');
    const path = url.pathname === '/api/index' ? `/api/${route}` : url.pathname;
    request.url = `${path}${url.search}`;
  }
  return handle(request, response);
};
