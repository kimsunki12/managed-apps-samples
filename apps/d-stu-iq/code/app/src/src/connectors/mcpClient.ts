/*
 * Work IQ Copilot MCP 클라이언트.
 * MCP 는 상태를 가지는 프로토콜이라 세션 협상 · 재시도 · JSON-RPC id 관리가 필요하다.
 * 구현은 Managed Apps 공식 스킬(add-workiq)의 검증된 코드를 그대로 따른다.
 */
import type { IOperationResult } from '@microsoft/managed-apps/data';
import { WorkIQCopilotMCPService } from '../../generated/services/WorkIQCopilotMCPService';
import type { QueryRequest } from '../../generated/models/WorkIQCopilotMCPModel';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

type CopilotConversationMessage = {
  text?: string;
  attributions?: Array<{
    attributionType?: string;
    providerDisplayName?: string;
    seeMoreWebUrl?: string;
  }>;
};

type CopilotConversation = {
  messages?: CopilotConversationMessage[];
};

function parseRpc(result: IOperationResult<unknown>): JsonRpcResponse {
  if (!result.success && result.error) {
    return { error: { message: result.error.message } };
  }

  const data: unknown = result.data;
  if (data == null) return {};
  if (typeof data === 'object') return data as JsonRpcResponse;
  if (typeof data === 'string') {
    const dataLines = data
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    const payload = dataLines.length ? dataLines.join('') : data;
    try {
      return JSON.parse(payload) as JsonRpcResponse;
    } catch {
      return { result: { raw: data } };
    }
  }

  return { result: { raw: data } };
}

export class McpSession {
  private nextId = 1;
  private sessionId: string | undefined;
  private conversationId: string | undefined;
  private initialized = false;

  private extractSessionId(raw: IOperationResult<unknown>): string | undefined {
    const container = raw as unknown as Record<string, unknown>;
    const dataObj =
      raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : undefined;
    const resultObj =
      dataObj?.result && typeof dataObj.result === 'object'
        ? (dataObj.result as Record<string, unknown>)
        : undefined;

    const candidates: Array<unknown> = [
      dataObj?.['Mcp-Session-Id'],
      dataObj?.mcpSessionId,
      dataObj?.sessionId,
      resultObj?.['Mcp-Session-Id'],
      resultObj?.mcpSessionId,
      resultObj?.sessionId,
      container['Mcp-Session-Id'],
      container.mcpSessionId,
      container.sessionId,
    ];

    const found = candidates.find((value) => typeof value === 'string' && value.length > 0);
    return typeof found === 'string' ? found : undefined;
  }

  private isSessionNotFound(res: JsonRpcResponse): boolean {
    const message = (res.error?.message ?? '').toLowerCase();
    return message.includes('session not found') || res.error?.code === -32001;
  }

  private resetSession(): void {
    this.sessionId = undefined;
    this.initialized = false;
  }

  private async send(
    method: string,
    params?: Record<string, unknown>,
    allowRetry = true
  ): Promise<JsonRpcResponse> {
    const req: JsonRpcRequest = { jsonrpc: '2.0', id: String(this.nextId++), method, params };
    const raw = (await WorkIQCopilotMCPService.mcp_m365copilot(
      this.sessionId,
      req as QueryRequest
    )) as unknown as IOperationResult<unknown>;

    const negotiatedSessionId = this.extractSessionId(raw);
    if (negotiatedSessionId) {
      this.sessionId = negotiatedSessionId;
    }

    const parsed = parseRpc(raw);

    if (allowRetry && method !== 'initialize' && this.isSessionNotFound(parsed)) {
      this.resetSession();
      await this.initialize();
      return this.send(method, params, false);
    }

    return parsed;
  }

  async initialize(): Promise<JsonRpcResponse> {
    const res = await this.send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'STU IQ', version: '1.0.0' },
    });
    this.initialized = !res.error;
    return res;
  }

  async callCopilotChat(message: string): Promise<{ text: string; conversationId?: string }> {
    if (!this.initialized) await this.initialize();
    const raw = await this.send('tools/call', {
      name: 'CopilotChat',
      arguments: {
        message,
        ...(this.conversationId ? { conversationId: this.conversationId } : {}),
      },
    });

    const parsed = extractCopilotText(raw);
    if (parsed.conversationId) {
      this.conversationId = parsed.conversationId;
    }

    return { text: parsed.text, conversationId: parsed.conversationId };
  }

  /** 새 대화로 시작한다. 추출 건마다 앞 대화가 끼어들면 안 될 때 쓴다. */
  newConversation(): void {
    this.conversationId = undefined;
  }
}

function extractContentText(res: JsonRpcResponse): string | undefined {
  const content = res.result?.content as Array<{ type?: string; text?: string }> | undefined;
  if (!Array.isArray(content)) {
    return undefined;
  }

  const textBlocks = content
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text!.trim())
    .filter((value) => value.length > 0);

  if (textBlocks.length === 0) {
    return undefined;
  }

  const jsonBlock = textBlocks.find(
    (block) => block.startsWith('{') && /"conversationId"|"rawResponse"|"reply"/.test(block)
  );
  if (jsonBlock) {
    return jsonBlock;
  }

  const nonMetadata = textBlocks.find((block) => !/^CorrelationId\s*:/i.test(block));
  return nonMetadata ?? textBlocks[0];
}

export function extractCopilotText(res: JsonRpcResponse): {
  text: string;
  conversationId?: string;
} {
  if (res.error) {
    return { text: `Error: ${res.error.message ?? JSON.stringify(res.error)}` };
  }

  const rawText = extractContentText(res);
  if (!rawText) {
    return { text: res.result ? JSON.stringify(res.result, null, 2) : '(no content returned)' };
  }

  try {
    const inner = JSON.parse(rawText) as {
      conversationId?: string;
      reply?: string;
      message?: string;
      rawResponse?: string;
    };

    if (typeof inner.rawResponse === 'string') {
      try {
        const convo = JSON.parse(inner.rawResponse) as CopilotConversation;
        const messages = Array.isArray(convo.messages) ? convo.messages : [];
        const attributed = messages.find(
          (m) => Array.isArray(m.attributions) && m.attributions.length > 0
        );
        const selected = attributed ?? messages[1] ?? messages[messages.length - 1];
        const replyText = selected?.text?.trim();
        if (replyText) {
          return { text: replyText, conversationId: inner.conversationId };
        }
      } catch {
        // 아래 단순 추출로 넘어간다.
      }
    }

    const fallbackText = inner.reply?.trim() || inner.message?.trim() || rawText;
    return { text: fallbackText, conversationId: inner.conversationId };
  } catch {
    return { text: rawText };
  }
}

/** 앱 전체가 공유하는 세션. 한 번 초기화하고 계속 쓴다. */
export const workIqSession = new McpSession();

export async function queryWorkIQ(prompt: string): Promise<string> {
  const { text } = await workIqSession.callCopilotChat(prompt);
  return text;
}

/**
 * 한 번만 쓰고 버리는 세션으로 부른다.
 *
 * 여러 요청을 동시에 보낼 때 쓴다. 공유 세션(workIqSession)은 JSON-RPC id 와
 * conversationId 를 하나만 들고 있어서, 동시에 부르면 서로의 대화가 섞이고
 * 응답이 뒤바뀔 수 있다. 요청마다 세션을 새로 만들면 그 문제가 없다.
 */
export async function queryWorkIQIsolated(prompt: string): Promise<string> {
  const session = new McpSession();
  const { text } = await session.callCopilotChat(prompt);
  return text;
}
