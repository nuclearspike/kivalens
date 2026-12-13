export const discoveryDocuments: Map<string, string>
export const markdownForPage: Map<string, string>
export function handleAiDiscovery(request: Pick<Request, 'url' | 'method'>): Response | null
