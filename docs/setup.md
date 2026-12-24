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

`--access`로 권한을 정합니다. 생략하면 `ask`입니다.

토큰은 이때 한 번만 나오고 터미널에는 출력되지 않습니다. 설정 파일에는 해시만 남으므로, 잃어버리면 새로 발급하세요.

### 권한

| 권한 | 보기 | 실행하는 명령 | `worktree rm` |
|---|---|---|---|
| `read` | 바로 | 거절 (403) | 거절 (403) |
| `ask` | 바로 | 사람이 승인하면 (202) | 사람이 승인하면 (202) |
| `trusted` | 바로 | 한 번 허용하면 길어도 하루 동안 바로. `terminal send`는 매번 승인 (202) | 사람이 승인하면 (202) |
| `full` | 바로 | 바로 | 사람이 승인하면 (202) |

보기는 목록과 `show`, `read`, `wait`, `agent installed`, `agent models`, `status`, `orchestration status`입니다. 터미널 화면과 대화 내용도 여기에 들어갑니다. 실행하는 명령은 `worktree create`, `worktree set`, `terminal send`, `terminal close`, `agent launch`, `agent send`입니다.

낯선 사람의 글을 읽는 에이전트에게는 `read`나 `ask`를 주세요. 같은 에이전트에게 직접 일을 시키기도 한다면 토큰을 나누세요. 낯선 사람의 글에서 시작된 일에는 `ask`, 직접 시킨 일에는 `trusted` 토큰을 쓰게 합니다.

토큰을 나누는 것만으로는 안전하지 않습니다. 속은 에이전트가 센 쪽을 집을 수 있기 때문입니다. 그래서 `trusted`의 허용도 낯선 사람의 글을 읽는 순간 끝나고, 시간이 지나도 저절로 돌아오지 않습니다. 이것을 알려 주는 relay를 연결하지 않으면 `trusted`는 `ask`와 똑같이 동작합니다.

발급한 토큰의 권한은 언제든 바꿀 수 있고, 돌고 있는 server에 바로 적용됩니다.

```sh
orca-worker set-access <이름> ask
orca-worker status            # 토큰마다 권한이 보입니다
```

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
| 202 | 사람의 승인을 기다립니다. `pending`이 승인 ID입니다. 아직 실행하지 않았습니다. |
| 400 | 요청 형식이 잘못됐습니다. |
| 401 | 토큰이 없거나 틀렸습니다. |
| 403 | 허용하지 않은 명령, 플래그, 경로이거나 토큰의 권한 밖(`forbidden`)입니다. |
| 429 | 동시 실행이나 승인 대기 한도를 넘었습니다. |
| 502 | 실행 중에 연결이 끊겨 결과를 모릅니다. 실행됐을 수 있습니다. |
| 503 | agent나 Orca에 연결할 수 없습니다. |

실패한 호출을 자동으로 다시 시도하지 않습니다. 허용하는 명령과 플래그는 `{"argv": ["help"]}`로 물어보거나 [command-table.ts](../src/domain/argv/command-table.ts)에서 봅니다.

호출하는 에이전트에게는 [호출 가이드](calling.md)를 주세요. 상황별 예시가 있습니다.

`--repo`나 `--worktree` 없이 부른 목록은 agent가 허용한 저장소의 줄만 남겨서 돌려줍니다. Orca의 답을 알아볼 수 없으면 내용 대신 `unexpected output`을 돌려줍니다.

## 5. 승인

`http://<server Tailscale IP>:47831/dashboard`에서 승인하거나, server에서 CLI를 씁니다.

```sh
orca-worker pending
orca-worker approve <id>
orca-worker deny <id>
```

ID가 `do-`로 시작하면 토큰이 물어본 명령이고, `rm-`으로 시작하면 삭제입니다. 대기 중인 요청은 메모리에만 있습니다. server를 다시 시작하면 실행되지 않고 사라집니다.

### 한동안 묻지 않기

매번 승인하기 번거로우면, 승인하면서 그 토큰이 한동안 묻지 않고 실행하도록 허용할 수 있습니다. `ask` 토큰은 한 시간, `trusted` 토큰은 길어도 하루입니다. 대시보드와 Discord DM에서도 할 수 있습니다.

```sh
orca-worker approve <id> --grant
orca-worker grants              # 지금 허용한 토큰과 남은 시간
orca-worker end-grant <이름>     # 바로 거두기
```

- 그 토큰에만 적용됩니다. `worktree rm`과 `terminal send`는 매번 묻습니다. 터미널에 입력할 수 있으면 무엇이든 할 수 있기 때문입니다.
- 시간이 지나거나 server를 다시 시작하면 사라집니다.
- 승인한 명령이 실행되지 않았으면 허용하지 않습니다.
- 토큰을 바꾸거나, 지우거나, 권한을 바꾸면 그 토큰의 허용과 대기 중인 요청도 함께 사라집니다.
- relay를 연결했으면, 호출자가 낯선 사람의 글을 읽거나 사람이 호출자를 멈추면 허용이 끝납니다. 글에 숨은 지시에 넘어갔을 수 있기 때문입니다.
- 허용은 승인할 때 화면에 적힌 상태까지만 인정합니다. 요청하기 전에 읽은 글이 있으면 알려 주고, 요청한 뒤에 읽은 글이 있으면 그 명령만 실행합니다.
- 호출자가 낯선 사람의 글을 처리하는 동안에는 한 번씩만 승인할 수 있습니다. `ask` 토큰은 읽은 지 10분이 지날 때까지 그렇습니다.

### Discord로 알림 받기 (선택)

요청은 10분이 지나면 사라집니다. 놓치지 않으려면 Discord 웹훅을 연결하세요. 요청이 오면 메시지를 보내고, 승인하거나 거부하거나 만료되면 그 메시지를 고칩니다. 웹훅은 알려 주기만 합니다. Discord에서 승인하려면 아래의 relay를 연결하세요.

Discord에서 나만 보는 채널의 **채널 편집 → 연동**에서 웹훅을 만들어 URL을 복사한 뒤 server에서 실행합니다.

```sh
orca-worker set-webhook --mention <내 Discord 사용자 ID> \
  --dashboard http://<server Tailscale IP>:47831/dashboard
orca-worker test-webhook
```

URL은 화면에 보이지 않게 물어보고 설정 파일(0600)에만 저장합니다. 가진 사람은 누구나 그 채널에 글을 쓸 수 있으니 토큰처럼 다루세요. `--mention`과 `--dashboard`는 생략해도 됩니다. 멘션은 요청이 몰려도 1분에 한 번만 보냅니다.

Discord에는 요청 내용이 전달됩니다. 저장소와 워크트리 폴더의 이름, 에이전트에게 보내거나 터미널에 입력할 글, 요청한 쪽의 이름, 대시보드 주소입니다. 끄려면 `orca-worker remove-webhook`을 실행합니다.

### Discord DM으로 승인하기 (선택)

relay는 Discord DM으로 주인에게 승인을 묻고, 호출자가 방금 낯선 사람의 글을 읽었는지 알려 주는 별도 서비스입니다. server에서 연결합니다.

```sh
orca-worker set-relay --url https://<relay 주소> --generate
```

server가 토큰을 만들어 설정 파일(0600)에 저장하고, 그 SHA-256만 출력합니다. 이 값을 relay의 `ORCA_LINK_SHA256`에 넣으세요. relay 쪽에서 정한 토큰이 있으면 `--generate` 없이 실행해 입력합니다. 토큰은 화면에 보이지 않고 인자로는 받지 않습니다. 파이프로 넣으려면 `--stdin`을 씁니다.

DM에는 실행할 내용이 모두 나옵니다. 너무 길어서 다 담지 못한 요청은 DM에서 거절만 할 수 있고, 허용하려면 대시보드에서 전체를 확인해야 합니다.

relay는 승인 버튼을 대신 전달하므로 server만큼 믿을 수 있는 곳에서 돌려야 합니다. 대시보드에서만 승인하려면 연결하지 마세요.

relay는 토큰을 구분하지 않습니다. 모든 토큰을 한 에이전트가 쓴다고 보고, 그 에이전트가 낯선 사람의 글을 읽으면 모든 토큰의 허용을 끝냅니다.

주소는 `https://`로 시작해야 합니다. 같은 기기의 relay만 `http://127.0.0.1:<포트>`를 쓸 수 있습니다. 끊으려면 `orca-worker remove-relay`를 실행합니다.

## 6. 토큰 교체

토큰은 네 개까지, agent는 두 개까지 함께 쓸 수 있어 중단 없이 바꿀 수 있습니다.

- **호출자**: `issue-token <새 이름> --access <쓰던 권한>`으로 하나 더 발급합니다. 호출자를 새 토큰으로 바꾼 뒤 `revoke-token <옛 이름>`을 실행합니다.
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

`agent wait`처럼 기다리는 명령은 이보다 5초 짧게, 여기서는 85초까지 기다릴 수 있습니다.

이제 토큰을 가진 쪽은 어디서든 허용한 저장소를 읽을 수 있고, `full` 토큰이면 터미널에 입력할 수도 있습니다. 암호처럼 다루세요.

## 8. GitHub Actions로 배포 (선택)

저장소에 아래 값을 넣으면 `main`에 푸시할 때마다 테스트를 거쳐 server에 배포합니다. 새 버전이 뜨지 않으면 이전 버전으로 되돌립니다.

| 종류 | 이름 | 값 |
|---|---|---|
| Variable | `DEPLOY_ENABLED` | `true` |
| Secret | `DEPLOY_HOST`, `DEPLOY_USER` | server의 Tailscale 이름과 로그인 계정 |
| Secret | `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET` | `tag:gh-runner`를 쓸 수 있는 Tailscale OAuth 클라이언트 |

Tailscale ACL에서 `tag:gh-runner`가 server에 Tailscale SSH로 접속할 수 있어야 합니다. server에서는 `loginctl enable-linger`를 한 번 실행해 두세요.

첫 배포는 설정 파일이 없으면 바이너리만 설치하고 멈춥니다. 2번을 마친 뒤 다시 실행하세요.

## 9. 업데이트

server와 agent는 허용 목록이 같아야 연결됩니다. 명령이나 플래그가 바뀐 버전은 두 기기를 모두 올려야 하고, 한쪽만 올린 동안 `/run`은 503을 돌려줍니다. 대기 중이던 요청과 허용은 server를 다시 시작할 때 사라집니다.

1. server를 새 버전으로 바꿉니다. GitHub Actions를 쓰면 `main`에 푸시하면 됩니다.
2. Orca가 있는 기기에서 같은 커밋을 받아 `./deploy/macos/install-agent.sh`를 실행합니다.

`orca-worker status`에 agent가 보이면 끝입니다. 호출자 쪽까지 확인하려면 아무것도 바꾸지 않는 `bun run smoke --read-only --url <주소> --token-stdin`을 쓰세요. 거절당한 agent는 1분마다 다시 연결하므로 순서를 바꿔도 됩니다.

### 권한이 생긴 버전으로 올릴 때

- server와 agent의 프로토콜 번호가 2로 바뀌었습니다. 두 기기를 모두 올려야 연결됩니다.
- 전에 발급한 토큰은 `full`로 남아 전과 똑같이 동작합니다. 낯선 사람의 글을 읽는 호출자라면 `orca-worker set-access <이름> ask`로 바꾸세요.
- 새로 발급하는 토큰은 `ask`입니다. 토큰을 교체할 때 확인하세요.

### 토큰을 나눌 수 있는 버전으로 올릴 때

- 허용 목록이 바뀌었습니다. 두 기기를 모두 올려야 연결됩니다.
- relay를 쓰면 relay를 먼저 올리세요. 전 버전의 relay는 필요한 상태를 다 알려 주지 않아, server가 모든 명령을 매번 묻습니다.
- 전 버전으로 되돌리려면 먼저 `revoke-token`으로 `trusted` 토큰을 지우고 토큰을 두 개 이하로 줄이세요. 전 버전은 그런 설정 파일을 읽지 못해 시작하지 않습니다.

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
