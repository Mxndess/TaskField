// Cliente da API REST.
export class ApiError extends Error {
  constructor(status, message, data = null) { super(message); this.status = status; this.data = data; }
}

/** Identifica esta aba: os avisos de tempo real das alterações feitas aqui não voltam para ela. */
export const TAB_ID = Math.random().toString(36).slice(2, 12);

async function request(method, path, body, extraHeaders = {}) {
  const opts = { method, headers: { 'X-Client-Id': TAB_ID, ...extraHeaders }, credentials: 'same-origin' };
  if (body instanceof Blob) {
    opts.body = body;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError(0, 'Sem conexão com o servidor.');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('auth:expired'));
    throw new ApiError(res.status, data?.error || `Erro ${res.status}`, data);
  }
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b = {}) => request('POST', p, b),
  patch: (p, b) => request('PATCH', p, b),
  del: (p) => request('DELETE', p),
  upload: (p, file) => request('POST', p, file, {
    'X-Filename': encodeURIComponent(file.name),
    'Content-Type': file.type || 'application/octet-stream',
  }),
  /** Upload com progresso (0..1) via XHR — útil para arquivos grandes. */
  uploadProgress: (p, file, onProgress) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', p);
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Client-Id', TAB_ID);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data?.error || `Erro ${xhr.status}`));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Falha no envio. O arquivo pode ser grande demais ou a conexão caiu.'));
    xhr.send(file);
  }),
};
