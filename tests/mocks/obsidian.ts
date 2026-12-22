export interface RequestUrlParam {
  url: string;
  method?: string;
  contentType?: string;
  body?: string | ArrayBuffer;
  headers?: Record<string, string>;
  throw?: boolean;
}

export interface RequestUrlResponse {
  status: number;
  headers: Record<string, string>;
  arrayBuffer: ArrayBuffer;
  json: any;
  text: string;
}

export type MockRequestHandler = (
  params: RequestUrlParam
) => Promise<Partial<RequestUrlResponse>> | Partial<RequestUrlResponse>;

let activeHandler: MockRequestHandler | null = null;

export function setMockRequestUrlHandler(handler: MockRequestHandler | null): void {
  activeHandler = handler;
}

export async function requestUrl(params: RequestUrlParam): Promise<RequestUrlResponse> {
  if (!activeHandler) {
    throw new Error('No mock requestUrl handler configured');
  }

  const partial = await activeHandler(params);
  const status = partial.status ?? 200;
  const text =
    partial.text ??
    (partial.json !== undefined ? JSON.stringify(partial.json) : '');
  const json =
    partial.json !== undefined
      ? partial.json
      : text
        ? (() => {
            try {
              return JSON.parse(text);
            } catch {
              return {};
            }
          })()
        : {};

  const response: RequestUrlResponse = {
    status,
    headers: partial.headers ?? {},
    arrayBuffer: partial.arrayBuffer ?? new ArrayBuffer(0),
    json,
    text,
  };

  if (params.throw !== false && status >= 400) {
    const err = new Error(`Request failed, status ${status}`) as Error & {
      status?: number;
      response?: RequestUrlResponse;
    };
    err.status = status;
    err.response = response;
    throw err;
  }

  return response;
}
