<div align="center">

# orca-worker

**원격 AI 에이전트에게 Orca를 안전하게 맡기는 브리지**

다른 기기에서 도는 AI가 내 컴퓨터의 [Orca](https://github.com/stablyai/orca)로 워크트리를 만들고 코딩 에이전트에게 지시를 보냅니다.<br>
허용한 명령만 토큰의 권한 안에서 실행되고, 삭제는 언제나 사람이 승인해야 실행됩니다.

[![CI](https://github.com/KGH1113/orca-worker/actions/workflows/ci.yml/badge.svg)](https://github.com/KGH1113/orca-worker/actions/workflows/ci.yml)
![Bun](https://img.shields.io/badge/Bun-1.5-14151a?logo=bun)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)

<br>

<img src="docs/images/dashboard.png" alt="대시보드. 왼쪽에는 에이전트가 한 일의 기록이 있고, 오른쪽에는 워크트리 삭제를 승인할지 묻는 요청이 남은 시간과 함께 떠 있습니다." width="860">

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

<table>
  <tr><th align="left" nowrap>허용 목록</th><td>정해진 명령과 플래그만 받습니다. 판단이 애매하면 거부하고, 셸은 거치지 않습니다.</td></tr>
  <tr><th align="left" nowrap>권한</th><td>토큰마다 보기만, 물어보고 실행, 바로 실행 중 하나를 정합니다. 새 토큰은 물어보고 실행합니다.</td></tr>
  <tr><th align="left" nowrap>사람의 승인</th><td>물어봐야 하는 명령과 워크트리 삭제는 10분 안에 사람이 승인하면 한 번만 실행됩니다. 한동안 묻지 않도록 허용할 수도 있습니다. relay를 연결하면 그 허용은 낯선 사람의 글을 읽는 순간 끝납니다.</td></tr>
  <tr><th align="left" nowrap>이중 확인</th><td>agent는 서버가 보낸 명령도 그대로 믿지 않고, 허용 목록과 실제 경로를 직접 다시 확인합니다.</td></tr>
  <tr><th align="left" nowrap>열린 포트 없음</th><td>Orca가 있는 컴퓨터는 밖으로 연결만 합니다. 서버도 localhost와 Tailscale 주소에서만 듣습니다.</td></tr>
  <tr><th align="left" nowrap>대시보드</th><td>무엇이 지워지고 무엇이 남는지 보고 승인하거나 거부합니다. 새 요청과 실행 결과는 새로 고침 없이 나타나고, 휴대폰에서도 쓸 수 있습니다.</td></tr>
  <tr><th align="left" nowrap>알림</th><td>승인을 기다리는 요청이 생기면 Discord로 알려 주고, 끝나면 그 메시지를 고칩니다.</td></tr>
  <tr><th align="left" nowrap>감사 로그</th><td>모든 호출과 승인을 기록하고, 토큰은 남기지 않습니다.</td></tr>
  <tr><th align="left" nowrap>단일 바이너리</th><td>대시보드까지 실행 파일 하나에 들어 있습니다.</td></tr>
</table>

<br>

<div align="center">

[설치와 설정](docs/setup.md) · [호출 가이드](docs/calling.md)

</div>
