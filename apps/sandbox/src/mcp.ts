import { StringDecoder } from 'node:string_decoder';
import { handleMcpJsonRpc, LOCAL_MCP_PROFILE, mcpParseError, type McpServerProfile } from '@rbd/mcp';
import type { SandboxWorkspaceManager } from './workspace.js';

// ---------------------------------------------------------------------------
// stdio transport
// ---------------------------------------------------------------------------

export interface McpStdioStreams {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/** Serves newline-delimited JSON-RPC until the input ends. Nothing else may write to the output. */
export async function runMcpStdioServer(
  manager: SandboxWorkspaceManager,
  { input = process.stdin, output = process.stdout }: McpStdioStreams = {},
  profile: McpServerProfile = LOCAL_MCP_PROFILE,
): Promise<void> {
  const handleLine = async (line: string): Promise<void> => {
    if (line.trim() === '') return;
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(mcpParseError())}\n`);
      return;
    }
    const response = await handleMcpJsonRpc(request, manager, profile);
    if (response) output.write(`${JSON.stringify(response)}\n`);
  };

  // Not `readline`: it also splits on U+2028, which is legal inside JSON strings.
  const decoder = new StringDecoder('utf8');
  let buffered = '';
  for await (const chunk of input) {
    buffered += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    const lines = buffered.split('\n');
    buffered = lines.pop()!;
    for (const line of lines) await handleLine(line);
  }
  await handleLine(buffered + decoder.end());
}
