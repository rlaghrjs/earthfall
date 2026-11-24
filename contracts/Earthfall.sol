// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Testnet-only fictional shared-earth game. No real-world damage model.
contract Earthfall {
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
    uint256 public currentSeason = 1;
    uint256 public constant version = 2;
    uint256 public constant CUSTOM_UNIT_PRICE = 0.0001 ether;
    uint8 public constant MAX_CUSTOM_POWER = 50;
    mapping(uint256 => Season) public seasons;
    /// @dev 보유 수량은 주소와 아이템 종류별로 저장해 시즌이 전환돼도 유지한다.
    mapping(address => mapping(uint8 => uint256)) public balanceOf;
    event ItemPurchased(
        address indexed player,
        uint8 indexed itemType,
        uint256 quantity,
        uint256 paid,
        uint64 timestamp
    );
    event ItemDropped(
        address indexed player,
        uint256 indexed seasonId,
        uint8 itemType,
        int32 latitude,
        int32 longitude,
        uint32 damage,
        uint64 timestamp
    );
    event CustomMissileLaunched(
        address indexed player,
        uint256 indexed seasonId,
        int32 latitude,
        int32 longitude,
        uint8 power,
        uint32 damage,
        uint256 paid,
        uint64 timestamp
    );
    event SeasonStarted(uint256 indexed seasonId, uint64 timestamp);
    event SeasonEnded(
        uint256 indexed seasonId,
        uint32 damage,
        uint8 reason,
        uint64 timestamp
    );
    error InvalidItem();
    error InvalidQuantity();
    error IncorrectPayment();
    error InvalidCoordinates();
    error InsufficientItems();
    error SeasonChanged();
    error InvalidConfiguration();
    constructor(uint256 duration, uint32 limit) {
        if (duration < 60 || limit < 30 || limit > 1000000000)
            revert InvalidConfiguration();
        seasonDuration = duration;
        damageLimit = limit;
        _start();
    }
    function priceOf(uint8 item) public pure returns (uint256) {
        if (item > 2) revert InvalidItem();
        return
            item == 0
                ? 0.0001 ether
                : item == 1
                    ? 0.0003 ether
                    : 0.00015 ether;
    }
    function damageOf(uint8 item) public pure returns (uint32) {
        if (item > 2) revert InvalidItem();
        return
            item == 0
                ? 10
                : item == 1
                    ? 30
                    : 15;
    }
    /// @notice 일반 아이템은 단가와 수량의 곱을 정확히 지불해야 구매할 수 있다.
    function buyItem(uint8 item, uint256 quantity) external payable {
        uint256 price = priceOf(item);
        if (quantity == 0 || quantity > 100) revert InvalidQuantity();
        if (msg.value != price * quantity) revert IncorrectPayment();
        balanceOf[msg.sender][item] += quantity;
        emit ItemPurchased(
            msg.sender,
            item,
            quantity,
            msg.value,
            uint64(block.timestamp)
        );
    }
    /// @notice 보유한 일반 아이템 하나를 사용한다. 좌표는 도 단위 값에 10,000을 곱한 정수다.
    function dropItem(
        uint8 item,
        int32 latitude,
        int32 longitude,
        uint256 expectedSeason
    ) external {
        uint32 damage = damageOf(item);
        if (
            latitude < -900000 ||
            latitude > 900000 ||
            longitude < -1800000 ||
            longitude > 1800000
        ) revert InvalidCoordinates();
        if (expectedSeason != currentSeason) revert SeasonChanged();
        if (balanceOf[msg.sender][item] == 0) revert InsufficientItems();
        // 시간이 만료된 경우 먼저 다음 시즌을 시작하고 이 투하를 새 시즌에 기록한다.
        if (
            block.timestamp >=
            uint256(seasons[currentSeason].startedAt) + seasonDuration
        ) _end(1);
        balanceOf[msg.sender][item]--;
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
        // 한도를 채운 투하는 현재 시즌에 남기고, 다음 시즌은 피해량 0에서 시작한다.
        if (season.damage >= damageLimit) _end(2);
    }
    /// @notice Power is derived from exact payment, never trusted from the client.
    function launchCustom(
        int32 latitude,
        int32 longitude,
        uint256 expectedSeason
    ) external payable {
        if (
            msg.value < CUSTOM_UNIT_PRICE ||
            msg.value > CUSTOM_UNIT_PRICE * MAX_CUSTOM_POWER ||
            msg.value % CUSTOM_UNIT_PRICE != 0
        ) revert IncorrectPayment();
        if (
            latitude < -900000 ||
            latitude > 900000 ||
            longitude < -1800000 ||
            longitude > 1800000
        ) revert InvalidCoordinates();
        if (expectedSeason != currentSeason) revert SeasonChanged();
        // 시간이 만료된 경우 먼저 다음 시즌을 시작하고 이 투하를 새 시즌에 기록한다.
        if (
            block.timestamp >=
            uint256(seasons[currentSeason].startedAt) + seasonDuration
        ) _end(1);
        uint8 power = uint8(msg.value / CUSTOM_UNIT_PRICE);
        uint32 damage = uint32(power) * 10;
        Season storage season = seasons[currentSeason];
        season.damage += damage;
        season.drops++;
        emit CustomMissileLaunched(
            msg.sender,
            currentSeason,
            latitude,
            longitude,
            power,
            damage,
            msg.value,
            uint64(block.timestamp)
        );
        // 한도를 채운 투하는 현재 시즌에 남기고, 다음 시즌은 피해량 0에서 시작한다.
        if (season.damage >= damageLimit) _end(2);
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
