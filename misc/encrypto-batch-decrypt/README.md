# Encrypto 批量解密脚本

通过 Windows UI Automation 自动操作 Encrypto 1.0.1，批量解密 `.crypto` 文件。

脚本会读取 Encrypto 界面中的密码提示，将提示作为游戏王卡名查询百鸽（ygocdb）API，并使用搜索结果的卡片 `id` 作为解密密码。

## 功能

- 递归扫描目录中的 `.crypto` 文件，并按文件内容识别无后缀或改了后缀的 Encrypto 容器，自动为其补上 `.crypto` 后缀后处理。
- 每个文件自动读取 Encrypto 密码提示并查询卡片密码。
- 默认把解密结果保存到对应 `.crypto` 文件旁边。
- 默认保留所有 `.crypto` 源文件；使用 `--delete-source` 时，解密并保存成功的源文件会移入 Windows 回收站（可还原）。
- 保留源目录的相对子目录结构。
- 默认跳过已有输出，避免覆盖。
- 使用 `--overwrite` 时自动确认覆盖。
- 单个文件失败后记录日志并继续处理后续文件。
- 每个文件使用独立的 Encrypto 进程，避免前一个文件的界面状态影响后续文件。
- 只有 Encrypto 显示 `File Decrypted and Saved!` 完成界面且输出文件存在时，才记录为成功。
- 全部处理结束后自动关闭 Encrypto。

## 环境要求

- Windows
- Encrypto 1.0.1，默认安装位置：

  ```text
  C:\Program Files\Encrypto\Encrypto.exe
  ```

- [uv](https://docs.astral.sh/uv/)
- 能够访问 `https://ygocdb.com/api/v0/`

## 使用方法

### 无后缀文件自动识别与改名

Windows 版 Encrypto 依靠 `.crypto` 后缀进入解密模式。目录模式下，脚本除了收集 `.crypto` 文件，还会检查其他文件的内容：符合 Encrypto 容器特征（文件头 `MPE1` 及尾部目录定位结构）的文件，会自动在原文件名末尾追加 `.crypto`（例如 `example` 改为 `example.crypto`），随后按普通 `.crypto` 文件走统一的解密流程。

- 改名只增加后缀，不修改文件内容、不改变所在子目录；改名后的 `.crypto` 文件和手动改名的文件一样，解密完成后默认保留在原地作为源文件（指定 `--delete-source` 且解密成功时移入回收站）。
- 如果同目录已存在同名 `<原名>.crypto`，脚本不会覆盖，会跳过该文件并在日志中记录警告，请人工确认是否为重复文件。
- 不符合 Encrypto 容器结构的普通无后缀文件（如 `README`、`LICENSE`）或其他后缀文件保持原样，不会被改名。
- 输入为单个文件时识别规则一致：符合 Encrypto 容器特征的非 `.crypto` 文件也会自动追加 `.crypto` 后处理；若同名 `<原名>.crypto` 已存在（抛 `FileExistsError`）或内容不符合 Encrypto 特征（抛 `ValueError`），则直接报错退出，不会静默跳过或覆盖文件。

手动改名后处理单个文件的用法保持不变：

```powershell
Rename-Item -LiteralPath "C:\待解密\example" -NewName "example.crypto"
uv run .\encrypto_batch_decrypt.py "C:\待解密\example.crypto"
```

### 批量处理目录

下面的命令递归处理 `C:\待解密`，每个结果保存到对应源文件旁边：

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密"
```

例如处理脚本上一级的测试目录：

```powershell
uv run .\encrypto_batch_decrypt.py ..
```

### 处理单个文件

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密\example.crypto"
```

### 保存到指定目录

第二个位置参数可以指定输出根目录：

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密" "D:\已解密"
```

### 覆盖已有输出

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密" --overwrite
```

### 解密成功后删除原文件（移入回收站）

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密" --delete-source
```

也可以使用等价别名 `--recycle-source`。

行为规则：

- 只有 Encrypto 显示完成界面且输出文件确认存在（记录为 `OK`）后，脚本才把该文件的源 `.crypto` 文件移入 Windows 系统回收站，可在回收站里还原，不做永久删除。
- `SKIP`（输出已存在跳过）和 `FAILED`（解密或保存失败）的源文件全部保留不动；本次自动改名得到的 `<原名>.crypto` 在解密成功后同样作为源文件移入回收站。
- 正常流程下先关闭当前文件的 Encrypto 窗口再执行回收，减少源文件句柄占用导致的移动失败（与 `--keep-open` 同时使用且保留最后一个窗口时，回收仍会尝试执行）。
- 如果移入回收站失败（例如文件被其他程序占用、所在磁盘或网络位置不支持回收站、路径超出系统限制等），脚本不会改为永久删除，只记录警告并保留源文件，该文件仍保持 `OK` 状态且不影响退出码。

### 完成后保留 Encrypto 窗口

默认会自动关闭 Encrypto。如需保留完成界面：

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密" --keep-open
```

### 调整超时

解密及保存完成的单步超时默认是 1800 秒（30 分钟）。它只是最长等待上限；界面状态一旦变化，脚本会立即继续，不会固定等待 30 分钟。

如果需要处理更大的文件或较慢的磁盘，可以进一步提高：

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密" --timeout 3600
```

点击 `Save As...` 后等待 Windows 保存对话框出现的上限是 60 秒。这个阶段实测通常只需数秒，并以 0.05 秒间隔检测。

### 检查 UI Automation 控件

排查不同 Encrypto 界面版本时使用：

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密\example.crypto" --inspect
```

## 已有文件处理规则

最终文件名以 Encrypto“另存为”对话框中自动给出的默认文件名为准。脚本会原样保留这个文件名，只修改保存目录，不会根据外层 `.crypto` 文件名自行拼接或猜测输出名称。

例如，输入文件可能叫：

```text
124638B.crypto
```

而 Encrypto 给出的默认文件名可能是：

```text
124638.7z.002
```

脚本最终保存的就是 `124638.7z.002`。如果无法读取保存框中的默认文件名，本次处理会直接报错，避免生成错误名称。

已有文件检查会在读取默认文件名之后进行。当该默认名称对应的输出已经存在时：

- 默认取消保存并记录 `SKIP`。
- 指定 `--overwrite` 后自动点击覆盖确认中的“是”。

## 密码来源

默认通过百鸽（ygocdb）API 自动获取每个文件的密码，无需额外指定参数。

流程如下：

1. 读取 Encrypto 中形如 `Hint: 深渊蔑噬` 的提示。
2. 请求 `https://ygocdb.com/api/v0/?search=深渊蔑噬`。
3. 在名称字段中进行精确匹配。
4. 使用唯一匹配结果的八位数字 `id` 作为密码。

接口连接失败时会有限重试。搜索不到唯一精确匹配时，该文件会失败并写入日志。

如果需要手动输入密码，使用 `--password-source prompt`：

```powershell
uv run .\encrypto_batch_decrypt.py "C:\待解密" --password-source prompt
```

脚本会在终端中询问一次密码，并将其复用于本次批量中的所有文件。

## 日志

日志文件名为：

```text
encrypto-batch.log
```

- 输入为单个文件时，日志写在该文件所在目录。
- 输入为目录时，日志写在输入目录根部。

常见状态：

```text
OK      解密并保存成功
Source moved to Recycle Bin  解密成功后源文件已移入回收站（仅 --delete-source）
SKIP    输出已经存在
FAILED  当前文件失败，脚本继续处理后续文件
Closed Encrypto  Encrypto 已在批次结束后关闭
```

## 注意事项

- 运行期间不要手动操作 Encrypto 的密码框、按钮或保存窗口。
- 目录扫描会处理 `.crypto` 文件，以及经内容识别确认的非 `.crypto` Encrypto 容器（后者先追加 `.crypto` 后缀）；其他文件会被忽略，目标 `<原名>.crypto` 已存在时跳过并记录警告。
- 脚本依赖 Encrypto 1.0.1 当前暴露的 UI Automation 控件 ID。
- `--overwrite` 会替换已有的解密输出；不加 `--delete-source` 时 `.crypto` 源文件始终保留。
- 如果 Encrypto 安装在其他位置，使用 `--encrypto` 指定：

  ```powershell
  uv run .\encrypto_batch_decrypt.py "C:\待解密" --encrypto "D:\Apps\Encrypto\Encrypto.exe"
  ```
