// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {ExitFair} from "../src/ExitFair.sol";

/// @notice Deploys ExitFair. The key is read from the environment - never hard-coded.
/// @dev    forge script script/DeployExitFair.s.sol:DeployExitFair --rpc-url $BSC_TESTNET_RPC_URL --broadcast
///         Optional FUND_ADDRESS sets the fund (defaults to the deployer). Optional CUSDC_ADDRESS sets the
///         confidential payout token (defaults to cUSDCMock on BSC Testnet).
contract DeployExitFair is Script {
    /// @dev cUSDCMock (ERC1967 proxy -> OZ ERC7984ERC20Wrapper 0.5.3, rate 1, underlying USDCMock) on BSC Testnet.
    address internal constant BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;

    function run() external returns (ExitFair exitFair) {
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);
        address fund = vm.envOr("FUND_ADDRESS", deployer);
        address cUSDC = vm.envOr("CUSDC_ADDRESS", BSC_TESTNET_CUSDC);

        // ZamaMultiChainConfig only resolves these chains; fail early instead of deploying a broken contract.
        require(block.chainid == 97 || block.chainid == 31337, "DeployExitFair: expected BSC Testnet (97) or local");

        vm.startBroadcast(deployerKey);
        exitFair = new ExitFair(fund, IERC7984ERC20Wrapper(cUSDC));
        vm.stopBroadcast();

        console.log("ExitFair deployed at:", address(exitFair));
        console.log("fund:", fund);
        console.log("cUSDC:", cUSDC);
        console.log("chainId:", block.chainid);
    }
}
