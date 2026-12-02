module.exports = async function confirmWholePsd(page) {
  const picker = page.getByRole("dialog", { name: "选择 PSD 绑定目标", exact: true });
  await picker.getByRole("treeitem", { name: "整个 PSD", exact: true }).click();
  await picker.getByRole("button", { name: "绑定", exact: true }).click();
};
