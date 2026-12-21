<div align="center">

# orca-worker

**원격 AI 에이전트에게 Orca를 안전하게 맡기는 브리지**

다른 기기에서 도는 AI가 내 컴퓨터의 [Orca](https://github.com/stablyai/orca)로 워크트리를 만들고 터미널에 지시를 보냅니다.<br>
허용한 명령만 실행되고, 삭제는 사람이 승인해야 실행됩니다.

[![CI](https://github.com/KGH1113/orca-worker/actions/workflows/ci.yml/badge.svg)](https://github.com/KGH1113/orca-worker/actions/workflows/ci.yml)
![Bun](https://img.shields.io/badge/Bun-1.5-14151a?logo=bun)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img src="docs/images/dashboard-light.png" alt="승인 대기 중인 워크트리 삭제 요청과 최근 활동을 보여 주는 대시보드" width="860">
</picture>

</div>

<br>

```mermaid
flowchart LR
    caller["AI 에이전트"] -- "HTTP" --> server
    human["사람"] -- "대시보드 · CLI" --> server
    server["<b>server</b><br>인증 · 허용 목록 · 승인"]
    agent["<b>agent</b><br>실제 경로 재검증"] -- "WebSocket" --> server
    agent --> orca["Orca"]
```

## 특징

- **허용 목록** — 정해진 명령과 플래그만 받습니다. 판단이 애매하면 거부하고, 셸은 거치지 않습니다.
- **사람의 승인** — 워크트리 삭제는 대기열에 들어갑니다. 10분 안에 사람이 승인하면 한 번만 실행됩니다.
- **서로 믿지 않는 두 기기** — agent는 서버가 보낸 명령도 그대로 믿지 않습니다. 허용 목록과 실제 경로를 직접 다시 확인한 뒤에 실행합니다.
- **열린 포트 없음** — Orca가 있는 컴퓨터는 밖으로 연결만 합니다. 서버도 localhost와 Tailscale 주소에서만 듣습니다.
- **실시간 대시보드** — 새 요청과 실행 결과가 새로 고침 없이 나타납니다.
- **감사 로그** — 모든 호출과 승인을 기록하고, 토큰은 남기지 않습니다.
- **단일 바이너리** — 대시보드까지 실행 파일 하나에 들어 있습니다.

<br>

<div align="center">

[설치와 설정](docs/setup.md)

</div>
