# 오프라인 합성 개발판 실행

Node 24.22.1과 저장소의 고정 의존성을 준비합니다. 이 실행기는 합성 품목이 들어 있는 매장 한 곳의 새 장부를 만듭니다. 브라우저와 서버는 같은 PC의 루프백 주소로 연결됩니다.

## 빈 장부 만들기

기존에 없는 장부 폴더를 고릅니다. 화면에서 쓸 4~12자리 개발용 PIN을 터미널에 직접 입력합니다.

```sh
counter_offline_dir="$HOME/counter-offline-demo"
printf '개발판 PIN: '
IFS= read -r -s counter_offline_pin
printf '\n'
printf '%s\n' "$counter_offline_pin" | pnpm exec tsx scripts/counter-offline-dev.ts init "$counter_offline_dir"
unset counter_offline_pin
pnpm exec tsx scripts/counter-offline-dev.ts serve "$counter_offline_dir"
```

터미널에 표시된 루프백 주소를 열어 PIN으로 로그인합니다. 합성 고객 이름과 품목을 적고 번호택을 붙인 뒤, 번호택 조회에서 품목을 완성하고 출고합니다. 수납은 실제로 받은 것으로 가정한 현금만 기록합니다. 청구액과 수납액의 차이는 장부에 미수로 표시됩니다.

접수 화면에서 **금액 미정·후불**을 선택할 수 있습니다. 이후 번호택 조회에서 금액과 사유를 입력하고 미리보기를 확인한 뒤 확정합니다. 금액을 확정하면 현금을 기록할 수 있습니다.

## 백업과 복원 확인

로그인한 화면에서 **백업 내려받기**를 누릅니다. 같은 개발판에서 내보낸 파일로 검증하며, 복원은 새 폴더에 만듭니다. 브라우저의 기본 다운로드 파일 이름은 `counter-offline.backup`입니다. 다른 위치에 저장했거나 브라우저가 이름을 바꿨다면 아래 경로를 실제 파일 경로로 바꾸고 복원본에서 사용할 PIN을 터미널에 직접 입력합니다.

```sh
counter_offline_backup="$HOME/Downloads/counter-offline.backup"
counter_offline_restored="$HOME/counter-offline-restored"
printf '복원본 PIN: '
IFS= read -r -s counter_offline_pin
printf '\n'
printf '%s\n' "$counter_offline_pin" | pnpm exec tsx scripts/counter-offline-dev.ts restore "$counter_offline_backup" "$counter_offline_restored"
unset counter_offline_pin
pnpm exec tsx scripts/counter-offline-dev.ts serve "$counter_offline_restored" 49016
```

복원본에서 번호택과 수납·미수를 확인합니다. 백업은 해당 시점의 합성 장부를 담으며, PIN 정보는 별도 폴더의 설정에서 관리합니다. 원본과 복원본을 서로 다른 주소의 브라우저 탭에서 열어 비교할 수 있습니다.
