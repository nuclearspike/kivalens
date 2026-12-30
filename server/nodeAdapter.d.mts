/** Node request/response <-> Fetch Request/Response, for the Node hosts. */
import type { IncomingMessage, ServerResponse } from 'node:http'
export declare function toRequest(req: IncomingMessage, res: ServerResponse): Request
declare class GzipPage { readonly bytes: Uint8Array }
export declare function nodeGzip(bytes: Uint8Array): GzipPage
export declare function sendResponse(res: ServerResponse, response: Response | GzipPage): Promise<void>
