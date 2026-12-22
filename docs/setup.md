# 설치와 설정

orca-worker는 두 기기에서 돕니다.

- **server**: 호출자의 요청을 받는 Linux 기기
- **agent**: Orca가 설치된 macOS 기기

두 기기는 같은 Tailscale 네트워크에 있어야 합니다.

## 1. 빌드

```sh
bun install
bun run build         # dist/orca-worker (지금 기기용)
bun run build:linux   # dist/orca-worker-linux-x64
```

바이너리에 Bun과 대시보드가 들어 있으므로, 실행할 기기에는 아무것도 설치하지 않아도 됩니다.

## 2. server

```sh
orca-worker init                      # ~/.config/orca-worker/config.json 생성 (0600)
orca-worker hash-passphrase --write   # 대시보드 패스프레이즈 설정
orca-worker check                     # 설정 검증
orca-worker serve
```

호출자에게 줄 토큰을 발급합니다. 이름은 대시보드와 감사 로그에 요청한 쪽으로 표시됩니다.

```sh
orca-worker issue-token <이름> | age -r <받는 쪽 공개키> -a > token.age
```

토큰은 이때 한 번만 나오고 터미널에는 출력되지 않습니다. 설정 파일에는 해시만 남으므로, 잃어버리면 새로 발급하세요.

상시 실행하려면 `deploy/linux/orca-worker.service`를 systemd 사용자 서비스로 설치하세요.

## 3. agent

```sh
./orca-worker init-agent --server ws://<server Tailscale IP>:47831/agent
$EDITOR ~/.config/orca-worker/agent.json   # repos 채우기
./orca-worker agent-check                  # Orca에 등록된 저장소와 대조

# agent를 server에 등록합니다. 토큰은 이 기기에 남고 해시만 전달됩니다.
./orca-worker agent-entry | ssh <user>@<server> '~/.local/bin/orca-worker add-agent'

./deploy/macos/install-agent.sh            # LaunchAgent로 상시 실행
```

`repos`에는 호출자가 다룰 수 있는 저장소를 적습니다.

```json
{
  "id": "<orca repo list --json 의 id>",
  "path": "/absolute/path/to/repo",
  "worktree_roots": ["~/orca/workspaces/<repo>"]
}
```

## 4. 호출

```sh
curl http://<server>:47831/run \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"argv": ["worktree", "list", "--json"]}'
```

| 상태 | 뜻 |
|---|---|
| 200 | 실행했습니다. `ok`, `exit`, `stdout`, `stderr`, `ms`를 돌려줍니다. |
| 202 | 사람의 승인을 기다립니다. `pending`이 승인 ID입니다. |
| 400 | 요청 형식이 잘못됐습니다. |
| 401 | 토큰이 없거나 틀렸습니다. |
| 403 | 허용하지 않은 명령, 플래그, 경로입니다. |
| 429 | 동시 실행이나 승인 대기 한도를 넘었습니다. |
| 502 | 실행 중에 연결이 끊겨 결과를 모릅니다. 실행됐을 수 있습니다. |
| 503 | agent나 Orca에 연결할 수 없습니다. |

실패한 호출을 자동으로 다시 시도하지 않습니다. 허용하는 명령과 플래그는 [command-table.ts](../src/domain/argv/command-table.ts)에 있습니다.

## 5. 승인

`http://<server Tailscale IP>:47831/dashboard`에서 승인하거나, server에서 CLI를 씁니다.

```sh
orca-worker pending
orca-worker approve <id>
orca-worker deny <id>
```

대기 중인 요청은 메모리에만 있습니다. server를 다시 시작하면 실행되지 않고 사라집니다.

## 6. 토큰 교체

토큰 두 개를 동시에 쓸 수 있어 중단 없이 바꿀 수 있습니다.

- **호출자**: `issue-token <새 이름>`으로 하나 더 발급합니다. 호출자를 새 토큰으로 바꾼 뒤 `revoke-token <옛 이름>`을 실행합니다.
- **agent**: `init-agent --rotate --label <새 이름>`을 실행하고 `agent-entry`로 다시 등록합니다. agent를 다시 시작한 뒤 server에서 `remove-agent <옛 이름>`을 실행합니다.

토큰이 새어 나갔다면 `revoke-token`부터 실행하세요. 돌고 있는 server에 바로 적용됩니다.

## 7. 인터넷에서 호출하기 (선택)

호출자를 Tailscale에 넣을 수 없으면 Cloudflare Tunnel로 `/run`과 `/health`만 엽니다. 대시보드와 agent 연결은 밖에서 보이지 않습니다. server에 nginx와 터널이 이미 있어야 합니다.

```sh
sudo python3 -I deploy/linux/publish-api.py --hostname orca.example.com
cloudflared tunnel route dns <터널 이름> orca.example.com
```

중간에 실패하면 nginx와 터널 설정을 원래대로 되돌립니다.

Cloudflare는 100초쯤 지나면 응답을 끊습니다. 그 전에 결과를 받도록 `config.json`의 제한 시간을 줄이고 `orca-worker reload`를 실행하세요.

```json
"timeout": { "default_s": 90, "max_s": 90 }
```

이제 토큰을 가진 쪽은 어디서든 허용한 저장소의 터미널에 입력할 수 있습니다. 암호처럼 다루세요.

## 8. GitHub Actions로 배포 (선택)

저장소에 아래 값을 넣으면 `main`에 푸시할 때마다 테스트를 거쳐 server에 배포합니다. 새 버전이 뜨지 않으면 이전 버전으로 되돌립니다.

| 종류 | 이름 | 값 |
|---|---|---|
| Variable | `DEPLOY_ENABLED` | `true` |
| Secret | `DEPLOY_HOST`, `DEPLOY_USER` | server의 Tailscale 이름과 로그인 계정 |
| Secret | `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET` | `tag:gh-runner`를 쓸 수 있는 Tailscale OAuth 클라이언트 |

Tailscale ACL에서 `tag:gh-runner`가 server에 Tailscale SSH로 접속할 수 있어야 합니다. server에서는 `loginctl enable-linger`를 한 번 실행해 두세요.

첫 배포는 설정 파일이 없으면 바이너리만 설치하고 멈춥니다. 2번을 마친 뒤 다시 실행하세요.

## 개발

```sh
bun test
bun run typecheck
bun run check
```

대시보드 글꼴에는 화면 문구에 쓰인 글자만 들어 있습니다. 문구에 새 글자가 생기면 테스트가 알려 주고, `bun run fonts`로 다시 만듭니다.

의존성은 안쪽으로만 향합니다. `tests/architecture.test.ts`가 이 규칙을 검사합니다.

| 폴더 | 역할 |
|---|---|
| `src/domain` | 순수 규칙: 명령 검증, 승인 대기열, 작업 결과 |
| `src/application` | 유스케이스와 포트(인터페이스) |
| `src/infrastructure` | 포트 구현: 설정 파일, 감사 로그, Orca 프로세스, Tailscale |
| `src/interfaces` | HTTP, 대시보드 API, agent 연결, 관리 소켓 |
| `src/bootstrap` | 구현을 조립하는 곳 |
| `src/cli` | 명령줄 |
| `web` | React 대시보드 |
