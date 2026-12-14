// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Testnet-only fictional shared-earth game. No real-world damage model.
contract EarthfallV3 {
    /// @dev reason 값은 진행 중이면 0, 시간 만료면 1, 피해 한도 도달이면 2다.
    struct Season {
        uint64 startedAt;
        uint64 endedAt;
        uint64 startBlock;
        uint32 damage;
        uint32 drops;
        uint8 reason;
    }

    uint256 public immutable seasonDuration;
    uint32 public immutable damageLimit;
    address public immutable launchSigner;
    uint256 public currentSeason = 1;
    uint256 public constant version = 3;
    mapping(uint256 => Season) public seasons;
    mapping(bytes32 => bool) public usedApproval;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
        );
    bytes32 private constant LAUNCH_TYPEHASH =
        keccak256(
            "Launch(address player,uint8 item,int32 latitude,int32 longitude,uint256 season,uint256 deadline,bytes32 id)"
        );
    uint256 private constant HALF_CURVE_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    event ItemDropped(
        address indexed player,
        uint256 indexed seasonId,
        uint8 itemType,
        int32 latitude,
        int32 longitude,
        uint32 damage,
        uint64 timestamp
    );
    event SeasonStarted(uint256 indexed seasonId, uint64 timestamp);
    event SeasonEnded(
        uint256 indexed seasonId,
        uint32 damage,
        uint8 reason,
        uint64 timestamp
    );

    error InvalidConfiguration();
    error InvalidItem();
    error InvalidCoordinates();
    error InvalidApproval();
    error SeasonChanged();

    constructor(uint256 duration, uint32 limit, address signer) {
        if (
            duration < 60 ||
            limit < 30 ||
            limit > 1000000000 ||
            signer == address(0)
        ) revert InvalidConfiguration();
        seasonDuration = duration;
        damageLimit = limit;
        launchSigner = signer;
        _start();
    }

    function damageOf(uint8 item) public pure returns (uint32) {
        uint32[12] memory damage = [
            uint32(10),
            30,
            0,
            0,
            12,
            18,
            18,
            14,
            0,
            24,
            22,
            26
        ];
        if (item >= damage.length || item == 2 || item == 3)
            revert InvalidItem();
        return damage[item];
    }

    /// @notice Consumes an approval issued for this wallet, target and season.
    function dropApproved(
        uint8 item,
        int32 latitude,
        int32 longitude,
        uint256 expectedSeason,
        uint256 deadline,
        bytes32 id,
        bytes calldata signature
    ) external {
        uint32 damage = damageOf(item);
        if (
            latitude < -900000 ||
            latitude > 900000 ||
            longitude < -1800000 ||
            longitude > 1800000
        ) revert InvalidCoordinates();
        if (expectedSeason != currentSeason) revert SeasonChanged();
        if (block.timestamp > deadline || usedApproval[id])
            revert InvalidApproval();
        bytes32 data = keccak256(
            abi.encode(
                LAUNCH_TYPEHASH,
                msg.sender,
                item,
                latitude,
                longitude,
                expectedSeason,
                deadline,
                id
            )
        );
        _checkSignature(data, signature);
        usedApproval[id] = true;

        if (
            block.timestamp >=
            uint256(seasons[currentSeason].startedAt) + seasonDuration
        ) _end(1);
        Season storage season = seasons[currentSeason];
        season.damage += damage;
        season.drops++;
        emit ItemDropped(
            msg.sender,
            currentSeason,
            item,
            latitude,
            longitude,
            damage,
            uint64(block.timestamp)
        );
        if (season.damage >= damageLimit) _end(2);
    }

    function _checkSignature(
        bytes32 data,
        bytes calldata signature
    ) private view {
        if (signature.length != 65) revert InvalidApproval();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > HALF_CURVE_ORDER || (v != 27 && v != 28))
            revert InvalidApproval();
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256("EARTHFALL"),
                keccak256("3"),
                block.chainid,
                address(this)
            )
        );
        if (
            ecrecover(
                keccak256(abi.encodePacked(hex"1901", domain, data)),
                v,
                r,
                s
            ) != launchSigner
        ) revert InvalidApproval();
    }
    function _end(uint8 reason) private {
        Season storage old = seasons[currentSeason];
        old.endedAt = uint64(block.timestamp);
        old.reason = reason;
        emit SeasonEnded(
            currentSeason,
            old.damage,
            reason,
            uint64(block.timestamp)
        );
        currentSeason++;
        _start();
    }
    /// @dev 시작 블록을 저장해 웹에서 시즌 이벤트를 조회할 때 범위를 정할 수 있게 한다.
    function _start() private {
        seasons[currentSeason] = Season(
            uint64(block.timestamp),
            0,
            uint64(block.number),
            0,
            0,
            0
        );
        emit SeasonStarted(currentSeason, uint64(block.timestamp));
    }
}
