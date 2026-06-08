import { execFile } from 'node:child_process';
import path from 'node:path';

const C4_RECEIVE = path.join(process.env.HOME, 'zylos/.claude/skills/comm-bridge/scripts/c4-receive.js');

function parseC4Response(stdout) {
  if (!stdout) return null;
  try {
    return JSON.parse(String(stdout).trim());
  } catch {
    return null;
  }
}

function callbacksFrom(callbacks) {
  if (typeof callbacks === 'function') return { onReject: callbacks };
  return callbacks || {};
}

function runC4Receive(channel, endpoint, content, callback) {
  execFile('node', [
    C4_RECEIVE,
    '--channel', channel,
    '--endpoint', endpoint,
    '--json',
    '--content', content
  ], { encoding: 'utf8', timeout: 30000 }, callback);
}

export function sendToC4(channel, endpoint, content, callbacks) {
  const { onReject, onSent } = callbacksFrom(callbacks);
  if (!content) {
    onReject?.('empty C4 content');
    return;
  }

  runC4Receive(channel, endpoint, content, (error, stdout) => {
    if (!error) {
      onSent?.();
      return;
    }

    const response = parseC4Response(error.stdout || stdout);
    if (response?.ok === false && response.error?.message) {
      onReject?.(response.error.message);
      return;
    }

    setTimeout(() => {
      runC4Receive(channel, endpoint, content, (retryError, retryStdout) => {
        if (!retryError) {
          onSent?.();
          return;
        }

        const retryResponse = parseC4Response(retryError.stdout || retryStdout);
        if (retryResponse?.ok === false && retryResponse.error?.message) {
          onReject?.(retryResponse.error.message);
        } else {
          onReject?.('C4 receive failed');
        }
      });
    }, 2000);
  });
}
