// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ExitFair} from "../src/ExitFair.sol";

/// @notice Deploys ExitFair. The key is read from the environment - never hard-coded.
/// @dev    forge script script/DeployExitFair.s.sol:DeployExitFair --rpc-url $BSC_TESTNET_RPC_URL --broadcast
///         Optional FUND_ADDRESS sets the fund (defaults to the deployer).
contract DeployExitFair is Script {
    function run() external returns (ExitFair exitFair) {
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);
        address fund = vm.envOr("FUND_ADDRESS", deployer);

        // ZamaMultiChainConfig only resolves these chains; fail early instead of deploying a broken contract.
        require(block.chainid == 97 || block.chainid == 31337, "DeployExitFair: expected BSC Testnet (97) or local");

        vm.startBroadcast(deployerKey);
        exitFair = new ExitFair(fund);
        vm.stopBroadcast();

        console.log("ExitFair deployed at:", address(exitFair));
        console.log("fund:", fund);
        console.log("chainId:", block.chainid);
    }
}
