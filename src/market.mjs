export const marketFeeBps = 250;
export const listingLifetime = 7 * 86400;
export const listingTypes = {
  Listing: [
    { name: 'id', type: 'bytes32' },
    { name: 'seller', type: 'address' },
    { name: 'item', type: 'uint8' },
    { name: 'price', type: 'uint96' },
    { name: 'deadline', type: 'uint64' },
  ],
};
