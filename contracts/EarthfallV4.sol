// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Testnet-only fictional shared-earth game. No real-world damage model.
contract EarthfallV4 {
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
    uint256 public constant version = 4;
    mapping(uint256 => Season) public seasons;
    /// @dev 방어가 실제로 시작된 블록이다. 참가자를 오래 기다려도 웹이 그동안의 블록을 조회하지 않게 한다.
    mapping(uint256 => uint64) public activeBlock;
    mapping(bytes32 => bool) public usedApproval;
    enum Phase { Recruiting, Active, Canceled, Collision, Defended }
    struct Contest {
        Phase phase;
        uint64 recruitmentEnds;
        uint256 entrants;
        uint256 fees;
        uint256 carriedPrize;
    }
    uint256 public constant entryFee = 0.001 ether;
    uint256 public immutable minimumEntrants;
    uint256 public immutable recruitmentDuration;
    uint256 public carryover;
    mapping(uint256 => Contest) public contests;
    mapping(uint256 => mapping(address => bool)) public joined;
    /// @dev 발사 횟수 제한은 없다. 지갑별 발사 횟수는 기록과 화면 표시에만 쓴다.
    mapping(uint256 => mapping(address => uint32)) public shots;
    mapping(uint256 => mapping(address => uint32)) public scores;
    mapping(uint256 => mapping(uint32 => uint256)) private scoreCounts;
    /// @dev 라운드별로 서로 다른 상위 점수 3개를 내림차순으로 보관한다. 0은 빈자리다.
    mapping(uint256 => uint32[3]) private topScores;
    mapping(uint256 => mapping(uint32 => uint256)) public prizeByScore;
    mapping(uint256 => mapping(address => bool)) public claimed;

    event Joined(uint256 indexed seasonId, address indexed player);
    error EntryClosed();
    error InvalidEntry();
    error RoundUnavailable();
    error NothingToClaim();
    error TransferFailed();

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
        );
    bytes32 private constant LAUNCH_TYPEHASH =
        keccak256(
            "Launch(address player,uint8 item,uint8 quantity,int32 latitude,int32 longitude,uint256 season,uint256 deadline,bytes32 id)"
        );
    uint256 private constant HALF_CURVE_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    /// @notice 거래 한 번에 같은 미사일을 쏠 수 있는 최대 개수다.
    uint8 public constant maxQuantity = 10;
    struct Launch {
        uint8 item;
        uint8 quantity;
        int32 latitude;
        int32 longitude;
        uint256 season;
        uint256 deadline;
        bytes32 id;
    }

    event ItemDropped(
        address indexed player,
        uint256 indexed seasonId,
        uint8 itemType,
        uint8 quantity,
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
    error InvalidQuantity();
    error InvalidCoordinates();
    error InvalidApproval();
    error SeasonChanged();

    constructor(uint256 duration, uint32 limit, address signer, uint256 recruiting, uint256 minEntrants) {
        if (
            duration < 60 || recruiting < 60 ||
            limit < 30 ||
            limit > 1000000000 ||
            signer == address(0)
        ) revert InvalidConfiguration();
        seasonDuration = duration;
        damageLimit = limit;
        launchSigner = signer;
        recruitmentDuration = recruiting;
        minimumEntrants = minEntrants;
        _start();
    }

    function damageOf(uint8 item) public pure returns (uint32) {
        uint32[12] memory damage = [
            uint32(10),
            126,
            0,
            0,
            19,
            41,
            37,
            48,
            0,
            57,
            106,
            147
        ];
        // 2, 3, 8번은 사용하지 않는 번호다.
        if (item >= damage.length || damage[item] == 0) revert InvalidItem();
        return damage[item];
    }

    /// @notice Consumes an approval issued for this wallet, target and season.
    function dropApproved(
        Launch calldata launch,
        bytes calldata signature
    ) external {
        if (launch.quantity == 0 || launch.quantity > maxQuantity) revert InvalidQuantity();
        uint32 damage = damageOf(launch.item) * launch.quantity;
        if (
            launch.latitude < -900000 ||
            launch.latitude > 900000 ||
            launch.longitude < -1800000 ||
            launch.longitude > 1800000
        ) revert InvalidCoordinates();
        if (launch.season != currentSeason) revert SeasonChanged();
        if (contests[launch.season].phase != Phase.Active ||
            block.timestamp >= uint256(seasons[launch.season].startedAt) + seasonDuration)
            revert RoundUnavailable();
        if (!joined[launch.season][msg.sender]) revert InvalidEntry();
        if (block.timestamp > launch.deadline || usedApproval[launch.id])
            revert InvalidApproval();
        bytes32 data = keccak256(
            abi.encode(
                LAUNCH_TYPEHASH,
                msg.sender,
                launch.item,
                launch.quantity,
                launch.latitude,
                launch.longitude,
                launch.season,
                launch.deadline,
                launch.id
            )
        );
        _checkSignature(data, signature);
        usedApproval[launch.id] = true;

        Season storage season = seasons[currentSeason];
        uint32 remaining = damageLimit - season.damage;
        if (damage > remaining) damage = remaining;
        shots[currentSeason][msg.sender] += launch.quantity;
        if (damage > 0) {
            uint32 previous = scores[currentSeason][msg.sender];
            if (previous > 0) scoreCounts[currentSeason][previous]--;
            scores[currentSeason][msg.sender] = previous + damage;
            scoreCounts[currentSeason][previous + damage]++;
            _track(currentSeason, previous, previous + damage);
        }
        season.damage += damage;
        season.drops += launch.quantity;
        emit ItemDropped(
            msg.sender,
            currentSeason,
            launch.item,
            launch.quantity,
            launch.latitude,
            launch.longitude,
            damage,
            uint64(block.timestamp)
        );
        if (season.damage == damageLimit) _finish(Phase.Defended);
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
                keccak256("4"),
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

    /// @notice 휴식이 끝나도 참가자가 없으면 모집을 계속한다. 이때 첫 참가자가 들어오면 휴식 시간을 처음부터 다시 센다.
    function join(uint256 expectedSeason) external payable {
        if (expectedSeason != currentSeason) revert SeasonChanged();
        Contest storage contest = contests[currentSeason];
        bool ended = block.timestamp >= contest.recruitmentEnds;
        if (contest.phase != Phase.Recruiting || (ended && contest.entrants > 0))
            revert EntryClosed();
        if (msg.value != entryFee || joined[currentSeason][msg.sender]) revert InvalidEntry();
        if (ended) contest.recruitmentEnds = uint64(block.timestamp + recruitmentDuration);
        joined[currentSeason][msg.sender] = true;
        contest.entrants++;
        contest.fees += msg.value;
        emit Joined(currentSeason, msg.sender);
    }

    function advance(uint256 expectedSeason) external {
        if (expectedSeason != currentSeason) revert SeasonChanged();
        Contest storage contest = contests[currentSeason];
        if (contest.phase == Phase.Recruiting && contest.entrants > 0 &&
            block.timestamp >= contest.recruitmentEnds) {
            if (contest.entrants < minimumEntrants) {
                _finish(Phase.Canceled);
            } else {
                contest.phase = Phase.Active;
                seasons[currentSeason].startedAt = uint64(block.timestamp);
                activeBlock[currentSeason] = uint64(block.number);
            }
        } else if (contest.phase == Phase.Active &&
            block.timestamp >= uint256(seasons[currentSeason].startedAt) + seasonDuration) {
            _finish(Phase.Collision);
        } else {
            revert RoundUnavailable();
        }
    }

    function claimable(uint256 round, address player) public view returns (uint256) {
        if (!joined[round][player] || claimed[round][player]) return 0;
        Phase phase = contests[round].phase;
        if (phase == Phase.Canceled) return entryFee;
        if (phase == Phase.Defended) return prizeByScore[round][scores[round][player]];
        return 0;
    }

    function claim(uint256 round) external {
        uint256 amount = claimable(round, msg.sender);
        if (amount == 0) revert NothingToClaim();
        claimed[round][msg.sender] = true;
        (bool sent,) = msg.sender.call{value: amount}("");
        if (!sent) revert TransferFailed();
    }

    function _finish(Phase phase) private {
        uint256 round = currentSeason;
        Contest storage contest = contests[round];
        contest.phase = phase;
        if (phase == Phase.Collision) {
            carryover += contest.fees;
        } else if (phase == Phase.Defended) {
            carryover = _allocatePrizes(round, contest.carriedPrize + contest.fees);
        }
        Season storage old = seasons[currentSeason];
        old.endedAt = uint64(block.timestamp);
        old.reason = phase == Phase.Defended ? 2 : 1;
        emit SeasonEnded(
            currentSeason,
            old.damage,
            old.reason,
            uint64(block.timestamp)
        );
        currentSeason++;
        _start();
    }
    /// @notice 라운드의 서로 다른 상위 점수 3개를 높은 순으로 반환한다. 점수가 없거나 동점으로 합쳐진 자리는 0이다.
    function topScoresOf(uint256 round) external view returns (uint32[3] memory) {
        return topScores[round];
    }

    /// @dev 한 지갑의 점수가 previous에서 next로 오를 때 상위 점수 목록을 갱신한다.
    /// 점수는 오르기만 하므로, 이전 점수가 목록에서 빠지면 그보다 높은 새 점수가 그 자리를 채운다.
    /// 이미 목록에 있는 점수와 동점이 되면 빈자리가 남지만, 그때는 목록의 동점자만으로 1~3위가 채워진다.
    /// 그래서 목록 밖의 점수를 다시 찾지 않아도 상금 배정은 항상 정확하다.
    function _track(uint256 round, uint32 previous, uint32 next) private {
        uint32[3] storage top = topScores[round];
        if (previous > 0 && scoreCounts[round][previous] == 0) {
            for (uint256 i; i < 3; i++) {
                if (top[i] != previous) continue;
                for (uint256 j = i; j < 2; j++) top[j] = top[j + 1];
                top[2] = 0;
                break;
            }
        }
        uint32 value = next;
        for (uint256 i; i < 3; i++) {
            if (top[i] == value) return;
            if (top[i] < value) (top[i], value) = (value, top[i]);
        }
    }

    function _allocatePrizes(uint256 round, uint256 pool) private returns (uint256 unpaid) {
        uint256 first = pool / 2;
        uint256 second = pool * 3 / 10;
        uint256[3] memory prizes = [first, second, pool - first - second];
        uint256 rank;
        unpaid = pool;
        // 발사 횟수에 제한이 없으므로 점수 범위를 훑지 않고, 추적해 둔 상위 점수 3개만 확인한다.
        for (uint256 k; k < 3 && rank < prizes.length; k++) {
            uint32 score = topScores[round][k];
            if (score == 0) break;
            uint256 count = scoreCounts[round][score];
            uint256 groupPrize;
            uint256 end = rank + count;
            while (rank < end && rank < prizes.length) groupPrize += prizes[rank++];
            uint256 share = groupPrize / count;
            prizeByScore[round][score] = share;
            unpaid -= share * count;
        }
    }
    /// @dev 시작 블록을 저장해 웹에서 시즌 이벤트를 조회할 때 범위를 정할 수 있게 한다.
    function _start() private {
        seasons[currentSeason].startBlock = uint64(block.number);
        contests[currentSeason] = Contest(Phase.Recruiting, uint64(block.timestamp + recruitmentDuration), 0, 0, carryover);
        emit SeasonStarted(currentSeason, uint64(block.timestamp));
    }
}
