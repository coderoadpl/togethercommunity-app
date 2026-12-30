const CHARACTERS = ['%', '0', '2', '3', '5', 'a'];

export const shortPercentTexts = (maxLength = 6): string[] => {
  const texts: string[] = [];
  let ofLength = [''];
  for (let length = 1; length <= maxLength; length += 1) {
    ofLength = ofLength.flatMap((text) => CHARACTERS.map((character) => text + character));
    texts.push(...ofLength);
  }
  return texts;
};
