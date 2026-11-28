// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Fixed-price settlement for EARTHFALL inventory listings.
contract EarthfallMarket {
    uint256 public constant FEE_BPS = 250;
    address public immutable listingSigner;
    address public immutable feeRecipient;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
        );
    bytes32 private constant LISTING_TYPEHASH =
        keccak256(
            "Listing(bytes32 id,address seller,uint8 item,uint96 price,uint64 deadline)"
        );
    uint256 private constant HALF_CURVE_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    struct Listing {
        bytes32 id;
        address seller;
        uint8 item;
        uint96 price;
        uint64 deadline;
    }

    struct Settlement {
        uint8 status; // 0 active, 1 sold, 2 cancelled
        address buyer;
        uint64 timestamp;
    }

    mapping(bytes32 => Settlement) public settlements;
    mapping(address => uint256) public proceeds;

    event Sold(
        bytes32 indexed id,
        address indexed seller,
        address indexed buyer,
        uint8 item,
        uint96 price,
        uint256 fee
    );
    event Cancelled(bytes32 indexed id, address indexed seller);
    event Withdrawn(address indexed wallet, uint256 amount);

    error InvalidListing();
    error Unavailable();
    error InvalidPayment();
    error Unauthorized();
    error WithdrawalFailed();

    constructor(address signer, address treasury) {
        if (signer == address(0) || treasury == address(0))
            revert Unauthorized();
        listingSigner = signer;
        feeRecipient = treasury;
    }

    function buy(
        Listing calldata listing,
        bytes calldata signature
    ) external payable {
        if (
            settlements[listing.id].status != 0 ||
            block.timestamp > listing.deadline
        ) revert Unavailable();
        if (listing.seller == msg.sender) revert Unauthorized();
        if (listing.price == 0 || msg.value != listing.price)
            revert InvalidPayment();
        _verify(listing, signature);

        // The first execution consumes the listing before crediting either balance.
        settlements[listing.id] = Settlement(
            1,
            msg.sender,
            uint64(block.timestamp)
        );
        uint256 fee = (uint256(listing.price) * FEE_BPS) / 10000;
        proceeds[listing.seller] += uint256(listing.price) - fee;
        proceeds[feeRecipient] += fee;
        emit Sold(
            listing.id,
            listing.seller,
            msg.sender,
            listing.item,
            listing.price,
            fee
        );
    }

    function cancel(
        Listing calldata listing,
        bytes calldata signature
    ) external {
        if (listing.seller != msg.sender) revert Unauthorized();
        if (
            settlements[listing.id].status != 0 ||
            block.timestamp > listing.deadline
        ) revert Unavailable();
        _verify(listing, signature);
        settlements[listing.id] = Settlement(
            2,
            address(0),
            uint64(block.timestamp)
        );
        emit Cancelled(listing.id, msg.sender);
    }

    function withdraw() external {
        uint256 amount = proceeds[msg.sender];
        if (amount == 0) revert WithdrawalFailed();
        proceeds[msg.sender] = 0;
        (bool success, ) = payable(msg.sender).call{value: amount}("");
        if (!success) revert WithdrawalFailed();
        emit Withdrawn(msg.sender, amount);
    }

    function _verify(
        Listing calldata listing,
        bytes calldata signature
    ) private view {
        if (signature.length != 65) revert InvalidListing();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > HALF_CURVE_ORDER || (v != 27 && v != 28))
            revert InvalidListing();
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256("EARTHFALL Market"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
        bytes32 data = keccak256(
            abi.encode(
                LISTING_TYPEHASH,
                listing.id,
                listing.seller,
                listing.item,
                listing.price,
                listing.deadline
            )
        );
        if (
            ecrecover(
                keccak256(abi.encodePacked(hex"1901", domain, data)),
                v,
                r,
                s
            ) != listingSigner
        ) revert InvalidListing();
    }
}
