export function countItems(items: string[]) {
  let total = 0;
  for (let i = 0; i <= items.length; i++) total += (items[i] as string).length;
  return total;
}
