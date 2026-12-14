// 录制中点「×」时的确认卡片。
// 两个按钮都不做本地状态切换：选「继续录制」就是关窗，选「丢弃并退出」由主进程收尾，
// 因为丢弃要同时拆掉主进程的流式落盘（abortSink）和渲染进程的采集图。

const cancelBtn = document.getElementById('cancel') as HTMLButtonElement
const discardBtn = document.getElementById('discard') as HTMLButtonElement

/** 点过一次就锁住，避免连点让第二个 IPC 落到已销毁的窗口上 */
let busy = false

function cancel(): void {
  if (busy) return
  busy = true
  void window.api.quitCancel()
}

function discard(): void {
  if (busy) return
  busy = true
  void window.api.quitDiscard()
}

cancelBtn.addEventListener('click', cancel)
discardBtn.addEventListener('click', discard)
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); cancel() }
})

// 默认焦点给「继续录制」：录制中误触关闭时，回车不该把视频丢掉
cancelBtn.focus()
