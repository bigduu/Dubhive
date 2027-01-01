export async function pick(root, name, option) {
  await root.getByRole("combobox",{name,exact:true}).click()
  await root.getByRole("option",{name:option,exact:true}).click()
}
