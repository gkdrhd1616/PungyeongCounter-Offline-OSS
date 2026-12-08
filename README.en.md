# Pungyeong Counter Offline

[한국어](README.md) · [Watch or download the 50-second demo](https://raw.githubusercontent.com/gkdrhd1616/PungyeongCounter-Offline-OSS/main/docs/media/offline-demo.webm)

A local-first counter and ledger **source preview for independent laundry shops**. Try the workflow on one computer: take in a garment, assign a numbered tag, mark the work complete, hand it off, and see what is still owed. After the initial dependency fetch, the preview runs without a cloud service or an internet connection.

[![Offline demo: the restored ledger shows ₩400 charged, ₩150 recorded and ₩250 due](docs/media/offline-demo-preview.png)](https://raw.githubusercontent.com/gkdrhd1616/PungyeongCounter-Offline-OSS/main/docs/media/offline-demo.webm)

The demo uses a synthetic shirt and customer: tag **04-101**, ₩400 charged, ₩150 recorded as cash, and ₩250 due. The same tag and balance appear after restoring the downloaded backup into a separate ledger. The interface is currently in Korean; the video has English captions.

| Try in this preview | Outside the open-source preview |
| --- | --- |
| Intake, garment tags, completion and in-store handoff | Card terminals, real payments and payment-provider adapters |
| Deferred price confirmation, simulated cash records and balances due | OrderHub, head-office and locker integrations, customer notifications |
| A downloadable backup and restore into a fresh local folder | Store production records and a Windows installer |

Use **synthetic data only**. Do not expose the local server to the internet or use this preview as a production ledger.

## Run it locally

Use **Node.js 24.22.1 or newer within 24.x** and **pnpm 11.19.0**. Run from a clone of this repository.

```sh
# One-time step with internet access
pnpm --version
pnpm fetch

# These steps work offline with the same computer, OS and user account
pnpm install --offline --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm test
```

The following example uses Bash or zsh. Choose a disposable 4–12 digit test PIN when prompted and open the loopback URL printed by the server.

```sh
demo_root="$(mktemp -d)"
printf 'Demo PIN: '
IFS= read -r -s demo_pin
printf '\n'
printf '%s\n' "$demo_pin" | pnpm counter init "$demo_root/ledger"
unset demo_pin
pnpm counter serve "$demo_root/ledger"
```

1. **접수 (Intake):** enter a fake customer name, confirm there is no phone number, choose a sample garment and enter tag `04-101`. Click **접수 저장 (Save intake)**.
2. **번호택 · 완성 · 출고 (Tag · Complete · Handoff):** look up the tag, then click **완성 처리 (Complete)** and **출고 처리 (Hand off)**.
3. **현금 수납 (Record cash):** enter a simulated cash amount below the amount charged, confirm the exercise prompts, and check the **미수 (Balance due)**.
4. **장부 백업 (Ledger backup):** download the file. Use the same preview version to restore it into a new directory, then compare the tag and balance.

In another terminal, replace the two paths below with the downloaded backup file and a new directory that does not yet exist. The restore command asks for a new test PIN via standard input in this example.

```sh
backup_file='/path/to/downloaded.counter'
restored_dir='/path/to/new-restored-ledger'
printf 'Restored ledger PIN: '
IFS= read -r -s demo_pin
printf '\n'
printf '%s\n' "$demo_pin" | pnpm counter restore "$backup_file" "$restored_dir"
unset demo_pin
pnpm counter serve "$restored_dir" 49016
```

See [the Korean walkthrough](docs/OFFLINE_DEVELOPMENT.md) for the deferred-price flow. For feedback, open a [GitHub issue](https://github.com/gkdrhd1616/PungyeongCounter-Offline-OSS/issues) with synthetic examples; never attach real customer or ledger data.

## License

Project source is licensed under [MPL-2.0](LICENSE). See [third-party notices](THIRD_PARTY.md) for dependencies. The license does not grant rights to the existing product branding or access to operational services.
